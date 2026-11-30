import { isRecord } from "../../../shared/harness-tool.ts";

export interface FapSession { id: string; file?: string }
export interface FapUsage {
  input_tokens?: number; output_tokens?: number; cache_read_tokens?: number; thinking_tokens?: number; cost_usd?: number;
}
export type AgentFrame =
  | { type: "assistant" | "thinking" | "notice"; text: string }
  | { type: "tool_start"; id: string; name: string; input?: unknown }
  | { type: "tool_end"; id: string; output?: string; failed: boolean }
  | { type: "usage"; usage: FapUsage }
  | { type: "session"; session: FapSession };
export interface FapOutcome {
  status: "success" | "error" | "interrupted"; response: string; error?: string;
  from: "fap" | "process"; failures: number; usage?: FapUsage;
}
type Ack = { status: "active" | "queued" } | { status: "rejected" | "unknown"; reason: string };
type Steering = "applied" | "not_applied" | "unknown";
export interface FapContext { thread: string; model: string; preset: string; reasoning: string; session?: FapSession }
export function fapEnvironment(ctx: FapContext): Record<string, string> {
  return { FAP_VERSION: "1", FAP_THREAD: ctx.thread, FAP_MODEL: ctx.model, FAP_PRESET: ctx.preset, FAP_REASONING: ctx.reasoning,
    ...(ctx.session && { FAP_SESSION: ctx.session.id, ...(ctx.session.file !== undefined && { FAP_SESSION_FILE: ctx.session.file }) }) };
}
function agentFrame(raw: Record<string, unknown>): AgentFrame | null {
  switch (raw.type) {
    case "assistant": case "thinking": case "notice":
      return typeof raw.text === "string" ? { type: raw.type, text: raw.text } : null;
    case "tool_start":
      return typeof raw.id === "string" && typeof raw.name === "string" ? { type: raw.type, id: raw.id, name: raw.name, input: raw.input } : null;
    case "tool_end":
      return typeof raw.id === "string" ? { type: raw.type, id: raw.id, ...(typeof raw.output === "string" && { output: raw.output }), failed: raw.failed === true } : null;
    case "session":
      return typeof raw.id === "string" && raw.id && !raw.id.includes("\0") && (raw.file === undefined || typeof raw.file === "string" && !raw.file.includes("\0"))
        ? { type: raw.type, session: { id: raw.id, ...(raw.file !== undefined && { file: raw.file }) } } : null;
    case "usage": {
      const usage: FapUsage = {};
      for (const key of ["input_tokens", "output_tokens", "cache_read_tokens", "thinking_tokens", "cost_usd"] as const) {
        const n = raw[key];
        if (typeof n === "number" && Number.isFinite(n) && n >= 0 && (key === "cost_usd" || Number.isSafeInteger(n))) usage[key] = n;
      }
      return Object.keys(usage).length ? { type: "usage", usage } : null;
    }
    default: return null;
  }
}
interface PendingTurn {
  readonly id: string; readonly turnId: string; readonly ack: ReturnType<typeof Promise.withResolvers<Ack>>; readonly done: ReturnType<typeof Promise.withResolvers<FapOutcome>>;
  readonly emit: (frame: AgentFrame) => void;
  accepted: boolean; response: string; failures: number; usage?: FapUsage;
}
/** One line channel, not one process per prompt. Replies have IDs; the unnumbered output belongs to the oldest accepted turn. */
export class FapConversation {
  private seq = 0;
  private readonly greeting = Promise.withResolvers<string | null>();
  readonly ready = this.greeting.promise;
  private phase: "hello" | "ready" | "closed" = "hello";
  private closedReason?: string;
  private readonly turns: PendingTurn[] = [];
  private readonly steers = new Map<string, ReturnType<typeof Promise.withResolvers<Steering>>>();
  constructor(private readonly write: (line: string) => void) { this.send({ type: "hello", id: "hello", fap: 1 }); }

  private send(frame: object): void {
    try { this.write(`${JSON.stringify(frame)}\n`); }
    catch (error) { this.exit(error instanceof Error ? error.message : "Agent input closed."); }
  }
  prompt(turnId: string, message: string, emit: (frame: AgentFrame) => void) {
    if (this.phase !== "ready") throw new Error(this.closedReason ?? "FAP channel is not ready.");
    const turn: PendingTurn = { id: `p${++this.seq}`, turnId, ack: Promise.withResolvers<Ack>(), done: Promise.withResolvers<FapOutcome>(),
      accepted: false, emit, response: "", failures: 0 };
    this.turns.push(turn);
    this.send({ type: "prompt", id: turn.id, turn_id: turnId, message });
    return { ack: turn.ack.promise, done: turn.done.promise };
  }
  steer(message: string): Promise<Steering> {
    if (!this.turns[0]?.accepted) return Promise.resolve("not_applied");
    const id = `s${++this.seq}`, reply = Promise.withResolvers<Steering>();
    this.steers.set(id, reply);
    this.send({ type: "steer", id, message });
    return reply.promise;
  }
  abort(): void { if (this.turns[0]?.accepted) this.send({ type: "abort" }); }
  line(line: string): void {
    let raw: unknown;
    try { raw = JSON.parse(line); } catch { return; }
    if (!isRecord(raw) || this.phase === "closed") return;
    if (this.phase === "hello") {
      if (raw.type === "ready" && raw.id === "hello") { this.phase = "ready"; this.greeting.resolve(null); }
      return;
    }
    if (raw.type === "ack") {
      if (typeof raw.id !== "string") return;
      const steer = this.steers.get(raw.id);
      if (steer && (raw.status === "applied" || raw.status === "not_applied")) {
        this.steers.delete(raw.id); steer.resolve(raw.status); return;
      }
      const turn = this.turns.find(t => t.id === raw.id && !t.accepted);
      if (!turn) return;
      if (raw.status === "rejected") {
        const reason = typeof raw.reason === "string" ? raw.reason : "Agent rejected the prompt.";
        this.turns.splice(this.turns.indexOf(turn), 1);
        turn.ack.resolve({ status: "rejected", reason });
        turn.done.resolve({ status: "error", error: reason, from: "fap", response: "", failures: 0 });
      } else if (raw.status === "active" || raw.status === "queued") {
        turn.accepted = true; turn.ack.resolve({ status: raw.status });
      }
      return;
    }
    const turn = this.turns[0];
    if (!turn) return;
    // a frame that names another turn is late (or early): it never fills or ends this one
    if (typeof raw.turn_id === "string" && raw.turn_id !== turn.turnId) return;
    // before the ack only the session may come: it names the conversation, not a turn
    if (!turn.accepted && raw.type !== "session") return;
    if (raw.type === "turn_ended") {
      if (raw.status !== "success" && raw.status !== "error" && raw.status !== "interrupted") return;
      this.turns.shift();
      this.endSteers();
      turn.done.resolve({ status: raw.status, from: "fap", response: typeof raw.response === "string" ? raw.response : turn.response,
        ...(typeof raw.error === "string" && { error: raw.error }), failures: turn.failures, ...(turn.usage && { usage: turn.usage }) });
      return;
    }
    const frame = agentFrame(raw);
    if (!frame) return;
    if (frame.type === "assistant") {
      if (turn.response.length + frame.text.length > 4 * 1024 * 1024) { this.exit("Agent answer exceeded 4 MiB."); return; }
      turn.response += frame.text;
    }
    if (frame.type === "tool_end" && frame.failed) turn.failures++;
    if (frame.type === "usage") turn.usage = { ...turn.usage, ...frame.usage };
    turn.emit(frame);
  }
  private endSteers(): void {
    for (const steer of this.steers.values()) steer.resolve("unknown");
    this.steers.clear();
  }
  exit(reason: string): void {
    this.closedReason ??= reason;
    this.phase = "closed";
    this.greeting.resolve(reason);
    this.endSteers();
    for (const turn of this.turns.splice(0)) {
      turn.ack.resolve({ status: "unknown", reason });
      turn.done.resolve({ status: "error", from: "process", error: reason, response: turn.response, failures: turn.failures, ...(turn.usage && { usage: turn.usage }) });
    }
  }
}
