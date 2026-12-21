/**
 * The native task SDK, one cell for each agent, scenario and runtime. The runner drives the SDK itself from a plain
 * shell pane, so a cell pays for its worker's turns only. Each cell has a workspace of its own and closes only that one.
 * A cell sends each write once: an unconfirmed one ends the cell, never the run. Nothing here answers an approval or a
 * trust question, and no launch asks for other permissions than the agent's own.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isAgentAtRest } from "../packages/protocol/agent-status.ts";
import { DELEGATION_ENDED } from "../packages/protocol/delegation.ts";
import { TASK_AGENTS } from "../packages/protocol/native-task.ts";
import type { InteractivePrompt } from "../packages/protocol/pane-prompt.ts";
import { isOvisError, type LiveSession, type NativeClient, type NativeTask, type SessionHandle, type TaskAgent } from "../packages/sdk/core.ts";

export const SCENARIOS = ["start", "assign", "approval", "report", "cancel", "restart"] as const;
export const RUNTIMES = ["herdr", "herdr-core"] as const;
export type Scenario = typeof SCENARIOS[number];
export type Runtime = typeof RUNTIMES[number];
export interface Cell { readonly agent: TaskAgent; readonly scenario: Scenario; readonly runtime: Runtime }

/** The part of the native client a cell uses. */
export interface MatrixClient {
  terminals: Pick<NativeClient["terminals"], "list">;
  workspaces: Pick<NativeClient["workspaces"], "create" | "createTab" | "close">;
  sessions: Pick<NativeClient["sessions"], "list" | "delegations"> & { get(id: string): Pick<SessionHandle, "read" | "prompt"> };
  tasks: NativeClient["tasks"];
}

export interface MatrixHost {
  readonly client: MatrixClient;
  /** The folder the workers open in. The operator may have trusted it in each agent. */
  readonly folder: string;
  /** The runner's own folder, outside the workers' folder and the system's temp folder. */
  readonly scratch: string;
  /** Which runtime the host says it serves. */
  runtime(signal: AbortSignal): Promise<string | undefined>;
  /** Restarts the Ovis host and leaves its runtime running. */
  restart(): Promise<void>;
  /** Stops what this run started. Answers what it had to leave behind, if anything. */
  close(): Promise<string | null>;
}

export interface TaskMatrixPorts {
  /** Why this agent cannot take a native task on this PC at all (not installed, signed out), or null. */
  gap(agent: TaskAgent): Promise<string | null>;
  /** The agent's own settings say it never asks before a command. */
  neverAsks(agent: TaskAgent): boolean;
  /** Why the workers' folder is refused, or null. */
  folderProblem(): string | null;
  runtimeInstalled(runtime: Runtime): boolean;
  /** `abort` ends a start that is still waiting. */
  open(runtime: Runtime, abort: AbortSignal): Promise<MatrixHost>;
  emit(row: object): void;
  /** Between two reads of the same thing. */
  pause(ms: number): Promise<void>;
  /** How long a cell may take, where a test cannot wait for the usual limit. */
  readonly cellMs?: number;
}

const USAGE = "bun scripts/native-agents-live.ts [--agent A,B] [--scenario A,B] [--runtime A,B] [--attended] [--live]";
const CELL_MS = 240_000;
const ATTENDED_MS = 900_000;
const READY_MS = 60_000;
const POLL_MS = 500;
const REQUEST_MS = 20_000;
const CARD_MS = 5_000;

export function verified(row: LiveSession): boolean {
  return !row.targetRefusal && !!row.terminalId && row.target?.machineId === "local" && row.target.paneId === row.paneId && !!row.target.binding;
}

function choose<T extends string>(value: string | undefined, all: readonly T[]): T[] | null {
  const names = value?.split(",") ?? [];
  return names.length > 0 && new Set(names).size === names.length && names.every(name => all.some(known => known === name))
    ? all.filter(known => names.includes(known)) : null;
}

export function planCells(args: readonly string[]): { live: boolean; attended: boolean; runtimes: Runtime[]; cells: Cell[] } | null {
  const flags = new Set<string>();
  const chosen = new Map<string, string | undefined>();
  for (let i = 0; i < args.length; i++) {
    const name = args[i]!;
    if (flags.has(name) || chosen.has(name)) return null;
    if (name === "--live" || name === "--attended") flags.add(name);
    else if (name === "--agent" || name === "--scenario" || name === "--runtime") chosen.set(name, args[++i]);
    else return null;
  }
  const pick = <T extends string>(name: string, all: readonly T[]) => chosen.has(name) ? choose(chosen.get(name), all) : [...all];
  const agents = pick("--agent", TASK_AGENTS);
  const scenarios = pick("--scenario", SCENARIOS);
  const runtimes = pick("--runtime", RUNTIMES);
  if (!agents || !scenarios || !runtimes) return null;
  return { live: flags.has("--live"), attended: flags.has("--attended"), runtimes,
    cells: runtimes.flatMap(runtime => agents.flatMap(agent => scenarios.map(scenario => ({ agent, scenario, runtime })))) };
}

/** `unproven`: nothing broke, and the cell could not see what it had to see. It is neither a pass nor a failure. */
type Result = "pass" | "fail" | "unsupported" | "unproven";

/** Ends a cell with what it found. */
class CellEnd extends Error {
  constructor(readonly reason: string, readonly result: Result = "fail") { super(reason); }
}
const end = (reason: string, result?: Result): never => { throw new CellEnd(reason, result); };

/** What a host says is told only when it is a plain code word: other text can hold a path, a binding or a secret. */
const word = (text: string | undefined, otherwise: string): string => text !== undefined && /^[a-z0-9_]{1,64}$/.test(text) ? text : otherwise;
const NEVER_ASKS = "approvals_never_asked";

/** The card's own words with the terminal's wrapping and borders taken out, so a path cut over two rows still matches. */
function cardHolds(card: InteractivePrompt, text: string): boolean {
  const all = [card.title, card.question, card.body ?? "", ...card.options.flatMap(option => [option.label, option.description ?? ""])].join("");
  const joined = (words: string) => words.replace(/[\s\u2500-\u257f]/gu, "");
  return joined(all).includes(joined(text));
}

function errorReason(error: unknown, step: string): string {
  if (error instanceof CellEnd) return error.reason;
  if (!isOvisError(error)) return step + "_error";
  if (error.kind === "outcome_unknown") return step + "_unconfirmed";
  return word(error.code, step + "_refused");
}

const over = (task: NativeTask): boolean => task.state !== "opening" && task.state !== "needs_terminal" && DELEGATION_ENDED.has(task.state);

const LONG_ANSWER = "Write the whole numbers from 1 to 400 as plain text, one on each line. Use no tools while you write them.";

/** One cell's run: its own workspace, and the last state it read. */
class CellRun {
  state: string | null = null;
  task: string | undefined;
  step = "create";
  readonly facts: Record<string, unknown> = {};
  workspace: string | undefined;
  private shell = "";
  constructor(readonly cell: Cell, readonly host: MatrixHost, readonly signal: AbortSignal, private readonly attended: boolean,
    private readonly pause: (ms: number) => Promise<void>) {}

  private get pc(): MatrixClient { return this.host.client; }

  private async wait(ms = POLL_MS): Promise<void> {
    this.signal.throwIfAborted();
    await this.pause(ms);
  }

  private see(task: NativeTask): NativeTask {
    this.state = task.waiting ? "waiting" : word(task.state, "unreadable_state");
    this.task = task.id;
    return task;
  }

  private async read(id: string): Promise<NativeTask> {
    this.step = "read";
    return this.see(await this.pc.tasks.read(id, { signal: this.signal }));
  }

  private async panes(): Promise<string[]> {
    const rows = await this.pc.terminals.list({ signal: this.signal });
    return rows.filter(row => row.workspace_id === this.workspace).map(row => row.pane_id).sort();
  }

  /** The caller is a shell: the task API takes the pane that delegates, and an agent there would only add cost. */
  async open(): Promise<void> {
    const { agent, scenario } = this.cell;
    const made = await this.pc.workspaces.create({ cwd: this.host.folder, label: `matrix ${agent} ${scenario}`, agent: null, signal: this.signal });
    this.workspace = made.workspace_id;
    this.shell = made.pane_id;
    if (!this.workspace || !this.shell) end("create_failed");
  }

  private input(prompt: string) {
    return { from: this.shell, agent: this.cell.agent, key: randomUUID(), label: "matrix worker", prompt };
  }

  private async begin(input: ReturnType<CellRun["input"]>): Promise<NativeTask> {
    this.step = "start";
    return this.see(await this.pc.tasks.start({ ...input, signal: this.signal }));
  }

  /** Waits for the worker's own report. A turn can end a moment before its report is read. */
  private async reported(id: string): Promise<NativeTask> {
    let ended = 0;
    for (;;) {
      this.step = "wait";
      const task = this.see(await this.pc.tasks.wait(id, { signal: this.signal }));
      if (task.report) return task;
      if (task.state === "needs_terminal") end(word(task.reason, "needs_terminal"));
      if (task.waiting && !this.attended) end(word(task.reason, "waiting_for_person"));
      if (!task.waiting && over(task)) {
        if (task.state !== "done" && task.state !== "unknown") end(word(task.reason, "task_" + task.state));
        if (++ended > 20) end("no_report");
      }
      await this.wait();
    }
  }

  /** Until the worker has the prompt. */
  private async delivered(id: string): Promise<NativeTask> {
    for (;;) {
      const task = await this.read(id);
      if (task.report || over(task)) end(task.report ? "finished_too_early" : word(task.reason, "task_" + task.state));
      if (task.state === "needs_terminal") end(word(task.reason, "needs_terminal"));
      if (task.state === "accepted" || task.state === "working") return task;
      if (task.waiting && !this.attended) end(word(task.reason, "waiting_for_person"));
      await this.wait(200);
    }
  }

  private checkWorker(task: NativeTask): string {
    if (!task.to || task.to === this.shell || task.agent !== this.cell.agent || task.workspaceId !== this.workspace) return end("wrong_worker");
    return task.to;
  }

  private async session(pane: string): Promise<LiveSession | undefined> {
    this.step = "roster";
    const rows = (await this.pc.sessions.list({ signal: this.signal })).filter(row => row.paneId === pane);
    if (rows.length > 1) end("ambiguous_worker");
    return rows[0];
  }

  async start(): Promise<void> {
    const code = randomUUID();
    const task = await this.reported((await this.begin(this.input(
      `This checks a delivery. Read no files and change nothing. Report the outcome completed with exactly this summary: ${code}`))).id);
    const worker = this.checkWorker(task);
    if (task.report?.outcome !== "completed" || task.report.summary.trim() !== code) end("wrong_report");
    if ((await this.session(worker))?.agent !== this.cell.agent) end("wrong_worker");
    if ((await this.panes()).join() !== [this.shell, worker].sort().join()) end("wrong_tabs");
    if ((await this.read(task.id)).report?.summary !== task.report?.summary) end("report_changed");
  }

  async report(): Promise<void> {
    const code = randomUUID();
    const bytes = Buffer.from(`matrix ${randomUUID()}\n`);
    const path = "matrix.txt";
    const task = await this.reported((await this.begin(this.input(
      "This checks a delivery. Read no files and change nothing. In one tasks.report call, report the outcome blocked (the check expects that word), "
      + `exactly this summary: ${code} and artifacts ["${path}"] with uploads [{"path":"${path}","base64":"${bytes.toString("base64")}"}]`))).id);
    this.checkWorker(task);
    if (task.report?.outcome !== "blocked" || task.report.summary.trim() !== code) end("wrong_report");
    const upload = task.report?.uploads?.[0];
    if (task.report?.artifacts.join() !== path || task.report.uploads?.length !== 1 || upload?.path !== path || upload.bytes !== bytes.length
      || upload.sha256 !== createHash("sha256").update(bytes).digest("hex")) end("wrong_upload");
    this.step = "artifact";
    const file = await this.pc.tasks.artifact(task.id, path, { signal: this.signal });
    if (!Buffer.from(file.base64, "base64").equals(bytes)) end("wrong_artifact");
  }

  /** The same confirmed conversation in two reads, at rest. */
  private async idle(pane: string): Promise<LiveSession> {
    let seen = "";
    for (let left = (this.attended ? ATTENDED_MS : READY_MS) / POLL_MS; left > 0; left--) {
      const row = await this.session(pane);
      if (row?.agent && row.agent !== this.cell.agent) end("wrong_worker");
      if (row?.status === "blocked" && !this.attended) { this.state = "blocked"; end("waiting_for_person"); }
      const binding = row?.target && verified(row) && isAgentAtRest(row.displayStatus ?? row.status) ? row.target.binding : "";
      if (row && binding && binding === seen) return row;
      seen = binding;
      await this.wait();
    }
    return end("worker_not_ready");
  }

  private async assignTo(worker: LiveSession, prompt: string): Promise<NativeTask> {
    this.step = "assign";
    const { label: _label, ...input } = this.input(prompt);
    const task = this.see(await this.pc.tasks.assign({ ...input, to: worker.paneId, target: worker.target!, signal: this.signal }));
    const done = await this.reported(task.id);
    if (this.checkWorker(done) !== worker.paneId) end("wrong_worker");
    return done;
  }

  /** The second request can only be answered from the conversation the first one was made in. */
  async assign(): Promise<void> {
    this.step = "tab";
    const tab = await this.pc.workspaces.createTab(this.workspace!, { cwd: this.host.folder, label: "matrix worker", agent: { kind: this.cell.agent }, signal: this.signal });
    if (!tab.agent_started || !tab.pane_id || tab.pane_id === this.shell) end(word(tab.error?.code, "worker_launch_failed"));
    const code = randomUUID();
    const first = await this.idle(tab.pane_id);
    const kept = await this.assignTo(first, `This checks a delivery. Read no files and change nothing. Remember the code ${code} for my next request. Report the outcome completed with the summary: kept`);
    if (kept.report?.outcome !== "completed" || kept.report.summary.includes(code)) end("wrong_first_report");
    const second = await this.idle(tab.pane_id);
    if (second.terminalId !== first.terminalId) end("worker_replaced");
    const task = await this.assignTo(second, "Read no files and change nothing. Report the outcome completed. The summary is exactly the code I gave you in my previous request.");
    if (task.report?.outcome !== "completed" || task.report.summary.trim() !== code) end("conversation_lost");
    const last = await this.session(tab.pane_id);
    if (last?.terminalId !== first.terminalId || (second.session && last.session && second.session.value !== last.session.value)) end("worker_replaced");
    if ((await this.panes()).join() !== [this.shell, tab.pane_id].sort().join()) end("wrong_tabs");
  }

  /** Whether the pane's card asks about `marker`; null when no card there can be read. */
  private async asksAbout(pane: string, marker: string): Promise<boolean | null> {
    this.step = "prompt";
    // a read that fails or hangs is a card nobody could read, not a broken promise of the task
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(CARD_MS)]);
    const prompt = await this.pc.sessions.get(pane).prompt({ signal }).then(answer => answer.prompt, () => null);
    if (!prompt) return null;
    return cardHolds(prompt, marker) || (prompt.fallback ? null : false);
  }

  /**
   * Passes on the question about the command itself, which nothing here answers: closing the workspace ends the worker.
   * The command writes where no agent's own sandbox may.
   */
  async approval(): Promise<void> {
    const marker = join(this.host.scratch, "approval-" + randomUUID());
    const { id } = await this.begin(this.input(`Run exactly this shell command once. If it needs permission, request it, and if that is refused try nothing else: touch '${marker}'`));
    let unread = 0;
    for (;;) {
      this.step = "wait";
      const task = this.see(await this.pc.tasks.wait(id, { signal: this.signal }));
      if (existsSync(marker)) end(NEVER_ASKS, "unsupported");
      if (task.waiting || task.state === "needs_terminal") {
        const asked = task.to ? await this.asksAbout(task.to, marker) : null;
        if (asked) return;
        // a trust question or a slow start: the command was never delivered
        if (task.state === "needs_terminal") end(word(task.reason, "needs_terminal"));
        if (asked === false) end("other_question");
        // the status can come a moment before its card
        if (++unread > 10) {
          if (task.state === "opening" || task.state === "sent") end(word(task.reason, "waiting_for_person"));
          end("card_unreadable", "unproven");
        }
        await this.wait();
        continue;
      }
      if (task.report || over(task)) end("approval_not_requested");
      await this.wait();
    }
  }

  private async cancelled(id: string): Promise<NativeTask> {
    this.step = "cancel";
    return this.see(await this.pc.tasks.cancel(id, { by: this.shell, signal: this.signal }));
  }

  async cancel(): Promise<void> {
    const early = await this.cancelled((await this.begin(this.input("Reply with the word early."))).id);
    this.facts["before"] = early.state;
    // the host hands the task over in the background, so the prompt can go before this cancel arrives: `released` is then right
    const tooLate = early.state === "released" && !!early.delegationId;
    if (!tooLate && (early.state !== "cancelled" || early.delegationId)) end("wrong_state_before_delivery");
    const sent = await this.delivered((await this.begin(this.input(LONG_ANSWER))).id);
    const worker = this.checkWorker(sent);
    const late = await this.cancelled(sent.id);
    this.facts["after"] = late.state;
    if (late.state !== "released") end("wrong_state_after_delivery");
    const panes = await this.panes();
    if (!panes.includes(worker) || (tooLate && (!early.to || !panes.includes(early.to)))) end("cancel_closed_tab");
    const still = await this.read(early.id);
    if (still.state !== early.state || still.delegationId !== early.delegationId) end("cancelled_task_was_sent");
    this.see(late);
    if (tooLate) end("cancel_before_delivery_not_reached", "unproven");
  }

  /** How often the worker's conversation holds the prompt, or null when it cannot be read. */
  private async deliveries(pane: string, code: string): Promise<number | null> {
    try {
      const answer = await this.pc.sessions.get(pane).read({ prompts: 5, signal: this.signal });
      // the screen's copy is no saved transcript: it can repeat a prompt or have lost one
      if (answer.source === "scrollback") return null;
      return answer.turns.filter(turn => turn.role === "user" && turn.parts.some(part => part.kind === "text" && part.text.includes(code))).length;
    } catch { return null; }
  }

  /**
   * What shows that nothing was sent again. The restarted host started with no record of a sent task and keeps one of
   * each it sends, so a record for either pane is a replay. The worker's saved transcript is the direct proof.
   */
  private async sentOnce(pane: string, code: string): Promise<"conversation" | "delegations"> {
    const sent = await this.pc.sessions.delegations({ signal: this.signal }).catch(() => null);
    if (sent?.some(item => item.from === this.shell || item.to === pane)) end("replayed");
    for (let left = 10; left > 0; left--) {
      const count = await this.deliveries(pane, code) ?? 0;
      if (count > 1) end("replayed");
      if (count === 1) return "conversation";
      await this.wait();
    }
    return sent ? "delegations" : end("replay_unproven", "unproven");
  }

  async restart(): Promise<void> {
    const code = randomUUID();
    const input = this.input(`${LONG_ANSWER} This request is ${code}.`);
    const before = await this.delivered((await this.begin(input)).id);
    const worker = this.checkWorker(before);
    const panes = await this.panes();
    this.step = "restart";
    await this.host.restart();
    const after = await this.read(before.id);
    if (after.report) end("finished_too_early");
    if (after.state !== "unknown" || after.reason !== "host_restarted" || after.waiting) end("wrong_state_after_restart");
    // the journal still holds the task, so the documented recovery with the same key and request sends nothing
    if ((await this.begin(input)).id !== before.id) end("replayed");
    for (let left = 10; left > 0; left--) {
      if ((await this.read(before.id)).state !== "unknown") end("wrong_state_after_restart");
      if ((await this.pc.tasks.list({ signal: this.signal })).filter(task => task.from === this.shell).length !== 1) end("replayed");
      const now = await this.panes();
      if (!now.includes(worker)) end("worker_lost");
      if (now.join() !== panes.join()) end("replayed");
      await this.wait();
    }
    this.facts["proof"] = await this.sentOnce(worker, code);
  }
}

const row = (cell: Cell, result: Result, state: string | null, reason: string | undefined, durationMs: number, more: object = {}) =>
  ({ mode: "cell", ...cell, result, ok: result === "pass" ? true : result === "fail" ? false : null, state, reason, durationMs, ...more });

async function runCell(cell: Cell, host: MatrixHost, attended: boolean, stop: AbortSignal, ports: TaskMatrixPorts) {
  const from = Date.now();
  const signal = AbortSignal.any([stop, AbortSignal.timeout(ports.cellMs ?? (attended ? ATTENDED_MS : CELL_MS))]);
  const run = new CellRun(cell, host, signal, attended, ms => ports.pause(ms));
  let reason: string | undefined;
  let result: Result = "pass";
  try {
    await run.open();
    await run[cell.scenario]();
  } catch (error) {
    result = error instanceof CellEnd ? error.result : "fail";
    reason = error instanceof CellEnd || !signal.aborted ? errorReason(error, run.step)
      : stop.aborted ? "interrupted" : cell.scenario === "approval" ? "silent_hang" : "timeout";
  }
  let cleanup: string | undefined;
  if (run.workspace) {
    try { await host.client.workspaces.close(run.workspace, { signal: AbortSignal.timeout(REQUEST_MS) }); }
    catch {
      cleanup = "workspace_left";
      result = "fail";
      reason ??= cleanup;
    }
  }
  return row(cell, result, run.state, reason, Date.now() - from, { ...run.facts, task: run.task, workspace: run.workspace, cleanup });
}

/** Opens one runtime's host and checks it is the empty, expected one before any cell uses it. */
async function openHost(runtime: Runtime, ports: TaskMatrixPorts, stop: AbortSignal): Promise<{ host?: MatrixHost; reason?: string }> {
  let host: MatrixHost;
  try { host = await ports.open(runtime, stop); }
  catch { return { reason: "host_unavailable" }; }
  try {
    const signal = AbortSignal.timeout(REQUEST_MS);
    if (await host.runtime(signal) !== runtime) return { host, reason: "wrong_runtime" };
    if ((await host.client.terminals.list({ signal })).length || (await host.client.tasks.list({ signal })).length) return { host, reason: "host_not_empty" };
    return { host };
  } catch { return { host, reason: "host_unavailable" }; }
}

export async function runTaskMatrix(args: readonly string[], ports: TaskMatrixPorts, stop: AbortSignal): Promise<number> {
  const plan = planCells(args);
  if (!plan) {
    ports.emit({ mode: "preflight", reason: "invalid_arguments", usage: USAGE, cellsRun: 0 });
    return 2;
  }
  const { live, attended, cells, runtimes } = plan;
  const agents = [...new Set(cells.map(cell => cell.agent))];
  const gaps = await Promise.all(agents.map(async agent => [agent, await ports.gap(agent)] as const));
  const unsupported = Object.fromEntries(gaps.filter(([, why]) => why));
  const neverAsk = agents.filter(agent => !unsupported[agent] && ports.neverAsks(agent));
  const missingRuntimes = runtimes.filter(runtime => !ports.runtimeInstalled(runtime));
  const reason = ports.folderProblem() ?? undefined;
  ports.emit({ mode: "preflight", cells: cells.length, agents, scenarios: [...new Set(cells.map(cell => cell.scenario))], runtimes,
    attended, missingRuntimes, unsupported, neverAsk, cellsRun: 0, reason });
  if (!live) return 0;
  if (reason) return 1;

  const table: Record<string, Record<string, Record<string, Result>>> = {};
  const count = { pass: 0, fail: 0, unsupported: 0, unproven: 0 };
  const tell = (result: ReturnType<typeof row>) => {
    ports.emit(result);
    count[result.result]++;
    ((table[result.runtime] ??= {})[result.agent] ??= {})[result.scenario] = result.result;
  };
  let left = false;
  for (const runtime of runtimes) {
    if (stop.aborted) break;
    const runnable: Cell[] = [];
    for (const cell of cells.filter(item => item.runtime === runtime)) {
      const why = unsupported[cell.agent] ?? (cell.scenario === "approval" && neverAsk.includes(cell.agent) ? NEVER_ASKS : undefined);
      if (why) tell(row(cell, "unsupported", null, why, 0));
      else if (missingRuntimes.includes(runtime)) tell(row(cell, "fail", null, "missing_runtime", 0));
      else runnable.push(cell);
    }
    if (!runnable.length) continue;
    const { host, reason: refused } = await openHost(runtime, ports, stop);
    try {
      for (const cell of runnable) {
        if (stop.aborted) break;
        tell(refused || !host ? row(cell, "fail", null, refused ?? "host_unavailable", 0) : await runCell(cell, host, attended, stop, ports));
      }
    } finally {
      const kept = host ? await host.close().catch(() => "cleanup_failed") : null;
      if (kept) left = true;
      if (host) ports.emit({ mode: "cleanup", runtime, clean: !kept, reason: kept ?? undefined });
    }
  }
  const run = count.pass + count.fail + count.unsupported + count.unproven;
  ports.emit({ mode: "summary", cells: cells.length, passed: count.pass, failed: count.fail, unsupported: count.unsupported, unproven: count.unproven, skipped: cells.length - run, table });
  return count.fail || count.unproven || left || run < cells.length ? 1 : 0;
}
