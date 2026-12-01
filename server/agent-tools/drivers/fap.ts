import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { answer, refuse } from "../../../shared/harness-tool.ts";
import type { SessionRef, SessionState, TurnResult } from "../../../shared/harness-contract.generated.ts";
import { loadFapSpecs, nativeSpec, type NativeSpec } from "../fap-specs.ts";
import type { FapEvents } from "../events.ts";
import { receiptOf, type Ledger, type ToolChild } from "../ledger.ts";
import { PANE_RUN, PEER_RUN, type RunStore } from "../runs.ts";
import { untrusted } from "../turns.ts";
import type { Interrupted, Launch, Refusal, SessionDriver } from "./driver.ts";
import type { FapContext, FapOutcome } from "./fap-conversation.ts";
import { spawnFap } from "./fap-process.ts";
import { childLimitMs } from "./terminal.ts";

export interface NativeThread extends FapContext { cwd: string; specHash: string }
const signature = (spec: NativeSpec) => createHash("sha256").update(JSON.stringify(spec)).digest("hex");
const specGone = () => refuse("not_granted", "The FAP spec changed or was removed. Open a new thread.", "driver_changed");
type Runner = ReturnType<typeof spawnFap>;
interface Active { runner: Runner; ended: Promise<void> }
interface Options {
  ledger: Ledger; runs: RunStore; events: FapEvents; now: () => number; address: string; specsDir?: string;
}
const REPLY_MS = 10_000;
/** Release the listener on either branch; a request leaving doesn't cancel the agent's work. */
async function until<T>(work: Promise<T>, ms: number, signal?: AbortSignal): Promise<T | undefined> {
  if (signal?.aborted) return undefined;
  const stop = Promise.withResolvers<undefined>(), wake = () => stop.resolve(undefined);
  const timer = setTimeout(wake, ms);
  signal?.addEventListener("abort", wake, { once: true });
  try { return await Promise.race([work, stop.promise]); }
  finally { clearTimeout(timer); signal?.removeEventListener("abort", wake); }
}
export class NativeFapDriver implements SessionDriver {
  readonly wire = "fap" as const;
  private readonly active = new Map<string, Active>();
  private readonly stopping = new Map<string, Promise<void>>();
  private disposed = false;
  constructor(private readonly options: Options) {}
  /** Ends the turns a previous server left open, once the hub listens for their ends (hub.ts). */
  recover(): void {
    // No process from a previous server is ours to signal, and an uncertain prompt must never be replayed.
    for (const row of this.options.ledger.children.values()) {
      const turn = row.turns.at(-1);
      if (row.native && turn && turn.end === null) this.finish(row, turn, { from: "process", status: "error", response: "", failures: 0, error: "Ovis restarted before the turn ended." });
    }
  }
  dispose(): void { this.disposed = true; for (const { runner } of this.active.values()) void runner.stop(); }
  opens(kind: string): boolean { return nativeSpec(kind, this.options.specsDir) !== undefined; }
  /** The agents attached by a spec file in the person's drivers folder, and the files that failed to load. */
  attached() { return loadFapSpecs(this.options.specsDir); }
  async open({ run, kind, cwd, key, args, regranted, lead }: Launch) {
    const spec = nativeSpec(kind, this.options.specsDir);
    const changed = regranted();
    if (!spec || changed) { key.cancel(); return changed ?? refuse("unsupported", "No native FAP spec for this harness."); }
    const id = randomUUID();
    const native: NativeThread = { thread: id, cwd, model: typeof args.model === "string" ? args.model : spec.default_model ?? "default",
      preset: typeof args.permission_preset === "string" ? args.permission_preset : "read-only", reasoning: typeof args.reasoning === "string" ? args.reasoning : "", specHash: signature(spec) };
    const row: ToolChild = { id, terminal: `fap-${id}`, native, harness: kind, parent: run.self, run: key.id, starter: run.id, created: this.options.now(),
      held: false, drive: "fap", turns: [], ...(lead && { lead }), principal: run.harness === PANE_RUN ? "pane" : run.harness === PEER_RUN ? "pc" : "agent" };
    if (typeof args.key === "string") this.options.runs.rememberStart(run.id, args.key, row.run);
    this.options.ledger.children.set(row.terminal, row); this.options.ledger.save();
    return row;
  }
  async ready(row: ToolChild) { return !this.disposed && !!row.native && this.options.ledger.children.get(row.terminal) === row; }
  ref(row: ToolChild): SessionRef {
    return { address: row.terminal, uid: row.id, drive: this.wire, tier: "A", real_tui: "none", owner: "agent", place: null, machine: "local",
      harness: row.harness, agent_session_id: row.native?.session?.id ?? null, parent: row.parent, started_by: "agent", ...(row.lead && { lead: true }) };
  }
  async state(row: ToolChild): Promise<SessionState> {
    const last = row.turns.at(-1);
    return { state: !last ? "idle" : last.end === null ? "working" : "done", turn: last?.n ?? null };
  }
  private finish(row: ToolChild, turn: ToolChild["turns"][number], out: FapOutcome) {
    // a driver its hub let go writes nothing more: the hub that replaced it owns the shared files, and ends this turn on its restart
    if (this.disposed) return;
    const stop = out.status === "success" ? "end_turn" : out.status === "interrupted" ? "cancelled" : out.from === "process" ? "gone" : "unknown";
    const usage = out.usage;
    const message = out.response || out.status === "success" ? untrusted(row.terminal, out.response) : null;
    const result: TurnResult = { turn_id: `${row.id}.${turn.n}`, stop_reason: stop, turn_end: out.from === "fap" ? "strong" : "weak", end_from: out.from,
      answer_from: message ? "fap" : null, fidelity: "exact", final_message: message, error: out.error ? untrusted(row.terminal, out.error) : null,
      usage: usage ? { ...usage, ...(usage.input_tokens !== undefined && usage.output_tokens !== undefined && { tokens: usage.input_tokens + usage.output_tokens }),
        ...(usage.cost_usd !== undefined && { cost: { amount: usage.cost_usd, currency: "USD" } }) } : null, model: row.native?.model ?? null, failures: out.failures };
    turn.end = stop; turn.result = result; this.options.ledger.save();
    this.options.ledger.audit(row, "turn", turn.n, stop);
    this.options.events.emit({ session: row.terminal, type: "turn_ended", turn_id: `${row.id}.${turn.n}`, stop_reason: stop, end_from: out.from, turn_end: result.turn_end });
  }
  /** The refusal for a thread whose spec file changed or went since it started (spec: driver_changed), or null. */
  specChanged(row: ToolChild): Refusal | null {
    const spec = nativeSpec(row.harness, this.options.specsDir);
    return !row.native || !spec || signature(spec) !== row.native.specHash ? specGone() : null;
  }
  async send(row: ToolChild, args: Record<string, unknown>, maySend = () => true): Promise<object> {
    const stopping = this.stopping.get(row.id);
    if (stopping) await stopping;
    const ctx = row.native, spec = nativeSpec(row.harness, this.options.specsDir);
    if (!ctx || !spec || signature(spec) !== ctx.specHash) return specGone();
    if (this.disposed || !maySend()) return refuse("not_granted", "The request or grant ended.");
    if (row.held) return refuse("taken_over", "A person holds this session.");
    const key = typeof args.key === "string" ? args.key : null, task = String(args.task);
    const duplicate = key === null ? undefined : row.turns.find(t => t.key === key);
    if (duplicate) return duplicate.task !== task ? refuse("bad_request", "This key named another task.") : duplicate.seq === null ? refuse("unavailable", "Original delivery was not confirmed.")
      : answer("accepted", { session: row.terminal, accepted: true, turn_id: `${row.id}.${duplicate.n}`, key, duplicate: true });
    if (this.options.now() - row.created >= childLimitMs(row)) return refuse("time_limit", "This child no longer takes new work.");
    const active = this.active.get(row.id), last = row.turns.at(-1);
    if (active && last) {
      if (args.delivery !== "steer") return refuse("busy", "The child is working.");
      if (!spec.steer || key !== null) return refuse("unsupported", "This thread accepts only unkeyed, supported steers.");
      const taken = await until(active.runner.core.steer(task), REPLY_MS);
      if (taken !== "applied") return taken === "not_applied" ? refuse("busy", "Agent declined the steer.") : refuse("unavailable", "Steer delivery is unknown.");
      const record = this.options.ledger.audit(row, "send", last.n);
      return answer("accepted", { session: row.terminal, accepted: true, turn_id: `${row.id}.${last.n}`, key, duplicate: false, delivery: "steer", receipt: receiptOf(record, "send", key, false, "confirmed") });
    }
    if (args.delivery === "steer") return refuse("unsupported", "No turn is running to steer: send it as a new message.");
    const n = (last?.n ?? 0) + 1, turn_id = `${row.id}.${n}`;
    const turn: ToolChild["turns"][number] = { n, task, seq: null, end: null, key };
    row.turns.push(turn); this.options.ledger.save();
    const ended = Promise.withResolvers<void>();
    let runner: Runner | undefined;
    const finish = (out: FapOutcome) => {
      this.finish(row, turn, out);
      this.active.delete(row.id);
      if (runner) this.stopping.set(row.id, runner.stop().finally(() => { this.stopping.delete(row.id); }));
      ended.resolve();
    };
    try {
      runner = spawnFap(spec, ctx, ctx.cwd, { OVIS_AGENT_SOCKET: this.options.address, OVIS_AGENT_TOKEN_FILE: join(this.options.runs.dir, "tokens", `${row.run}.token`) });
      this.active.set(row.id, { runner, ended: ended.promise });
      const problem = await until(runner.core.ready, REPLY_MS);
      if (problem !== null) throw new Error(problem ?? "Agent did not answer hello.");
      const current = nativeSpec(row.harness, this.options.specsDir);
      if (!current || signature(current) !== ctx.specHash) {
        // no prompt was sent: a definite refusal, not an unknown delivery
        const changed = "The FAP spec changed or was removed before delivery. Open a new thread.";
        // nothing reached the agent: a retry under the key is a new send, refused the same way while the spec stays changed
        turn.key = null;
        finish({ from: "process", status: "error", response: "", failures: 0, error: changed });
        // Ovis's earlier callers keep the code they had here; the reason tells the face
        return refuse("unavailable", changed, "driver_changed");
      }
      if (this.disposed || !maySend()) throw new Error("The request or grant ended before delivery.");
      const message = ctx.session ? task : `Your parent thread is ${row.parent || row.starter}. Use the project instructions in ${ctx.cwd} for missing context.\n\n${task}`;
      const pending = runner.core.prompt(turn_id, message, frame => {
        if (frame.type === "session") { ctx.session = frame.session; this.options.ledger.save(); }
      });
      const ack = await until(pending.ack, REPLY_MS);
      if (!ack) throw new Error("Agent did not acknowledge delivery.");
      if (ack.status === "unknown" || ack.status === "rejected") {
        finish(await pending.done); return refuse(ack.status === "rejected" ? "bad_request" : "unavailable", ack.reason);
      }
      turn.seq = n; this.options.ledger.save();
      const record = this.options.ledger.audit(row, "send", n);
      this.options.events.emit({ session: row.terminal, type: "turn_started", turn_id });
      void pending.done.then(finish);
      return answer("accepted", { session: row.terminal, accepted: true, turn_id, key, duplicate: false, status: ack.status, receipt: receiptOf(record, "send", key, false, "confirmed") });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "The FAP process failed.";
      finish({ from: "process", status: "error", response: "", failures: 0, error: reason });
      return refuse("unavailable", reason);
    }
  }
  async answer() { return refuse("unsupported", "The FAP agent wire has no question-answer frame."); }
  async wait(row: ToolChild, ms: number, signal: AbortSignal) {
    const active = this.active.get(row.id);
    if (active && ms > 0) await until(active.ended, ms, signal);
    return answer("state", { session: row.terminal, state: await this.state(row) });
  }
  async result(row: ToolChild, id: unknown) {
    const turn = id === undefined ? row.turns.at(-1) : row.turns.find(t => `${row.id}.${t.n}` === id);
    if (id !== undefined && !turn) return refuse("unknown_session", "Unknown turn.");
    return turn?.result ? answer("result", { session: row.terminal, ...turn.result }) : answer("state", { session: row.terminal, state: await this.state(row) });
  }
  async interrupt(row: ToolChild, id: unknown): Promise<Interrupted | Refusal> {
    const turn = id === undefined ? row.turns.at(-1) : row.turns.find(t => `${row.id}.${t.n}` === id);
    if (id !== undefined && !turn) return refuse("unknown_session", "Unknown turn.", "no_turn");
    const turn_id = turn ? `${row.id}.${turn.n}` : null, active = this.active.get(row.id);
    if (!active || !turn || turn.end !== null) return { outcome: "already_ended", turn_id };
    active.runner.core.abort(); await until(active.ended, REPLY_MS);
    return { outcome: turn.end === "cancelled" ? "stopped" : turn.end === null ? "still_working" : turn.end === "gone" ? "exited" : "already_ended", turn_id };
  }
  async close(row: ToolChild) {
    if (row.held) return refuse("taken_over", "A person holds this session.");
    const active = this.active.get(row.id);
    if (active) { await active.runner.stop(); await active.ended; }
    await this.stopping.get(row.id);
    return null;
  }
}
