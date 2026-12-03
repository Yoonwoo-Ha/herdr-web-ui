import { createHash } from "node:crypto";
import type { AcpChild, AcpChildren } from "../acp/children.ts";
import { KeeperRequestError, type KeeperClient } from "../acp/client.ts";
import { NO_MODES, allowsDelegatedMode, childTier } from "./harnesses.ts";
import { receiptOf, type Ledger, type ToolChild } from "./ledger.ts";
import type { FapEvents } from "./events.ts";
import { HARNESS_LIMITS, UNASKED_HARNESSES, answer, harnessStopReason, refuse } from "../../shared/harness-tool.ts";
import type { SessionRef, SessionState, Untrusted } from "../../shared/harness-contract.generated.ts";
import { contentOf, contentRefusal } from "./fap-content.ts";
import { schemaPrompt } from "./json-schema.ts";
import { requestAnswer } from "./fap-requests.ts";

export function untrusted(from: string, text: string): Untrusted {
  const bytes = Buffer.from(text);
  return { untrusted: true as const, from, text: bytes.subarray(0, 65536).toString("utf8"), ...(bytes.length > 65536 ? { truncated: true as const } : {}) };
}
/** An ACP child follows its parent's tab, so Ovis chose no place for it (`place: null`); F4 in its keeper hands it to the real TUI. */
export const childRef = (row: ToolChild, child: AcpChild): SessionRef => ({ address: row.terminal, uid: row.id, drive: "acp", tier: childTier(row.harness, "acp", row.version ?? null), real_tui: "handoff", owner: "agent", place: null,
  machine: "local", harness: row.harness, ...(row.version && { version: row.version }), agent_session_id: child.client.session, parent: row.parent, started_by: "agent" });
export function childState(child: AcpChild, row?: ToolChild, parent = false): SessionState {
  const { client } = child;
  const turn = row?.turns.at(-1)?.n ?? null;
  if (client.agentGone || client.keeperGone) return { state: "gone", turn };
  if (client.pending().length) return { state: "waiting_human", turn, on: "approval" };
  const q = client.questions.current;
  if (q) {
    if (!q.parent || !q.field || row?.held || client.holdGeneration !== null) return { state: "waiting_human", turn, on: "question" };
    const { field } = q;
    return { state: "waiting_parent", turn, on: "question", ...(parent ? { question: { id: q.id, prompt: untrusted(child.terminal, field.prompt),
      choices: field.choices.map(c => untrusted(child.terminal, c.description ? `${c.label}\n${c.description}` : c.label)), multiple: field.multiple, accepts_text: field.custom !== null } } : {}) };
  }
  return { state: !client.connected || client.turn?.running ? "working" : client.turn ? "done" : "idle", turn };
}
export function delegatedMode(harness: string, client: KeeperClient, pinned?: string | null): string | null {
  const opened = client.initialPermissions;
  if (pinned === null || !opened || opened.allowAll === true || client.allowAll === true || (harness === "copilot" && client.allowAll !== false)) return null;
  if (pinned !== undefined) return client.sessionMode === (pinned === NO_MODES ? null : pinned) ? pinned : null;
  // a harness without modes reports none, at the start and since; the keeper checks the same at every prompt
  const unmoded = UNASKED_HARNESSES.includes(harness) && opened.mode === null && client.sessionMode === null;
  const initial = unmoded ? NO_MODES : opened.mode;
  return initial && allowsDelegatedMode(harness, initial) && (unmoded || client.sessionMode === initial) ? initial : null;
}

export class ChildTurns {
  private readonly watches = new Map<AcpChild, () => void>();
  private readonly closing = new AbortController();
  private readonly told = new Map<string, string>();
  private readonly closed = new Set<string>();
  constructor(private readonly ledger: Ledger, private readonly acp: AcpChildren, private readonly now: () => number, private readonly events?: FapEvents) {}
  close(): void { this.closing.abort(); for (const off of this.watches.values()) off(); this.watches.clear(); }
  forget(child: AcpChild): void { this.watches.get(child)?.(); this.watches.delete(child); this.told.delete(child.terminal); this.closed.delete(child.terminal); }
  watch(child: AcpChild): void {
    if (this.watches.has(child)) return;
    const change = () => {
      const row = this.ledger.children.get(child.terminal);
      const turn = row?.turns.at(-1);
      const client = child.client;
      if (row && row.id === child.id && client.connected && row.held !== (client.holdGeneration !== null)) {
        row.held = client.holdGeneration !== null;
        this.ledger.save();
      }
      // with the keeper gone the state reads "working" for want of facts: no event says so
      if (row && row.id === child.id && client.connected) this.tell(row, childState(child, row));
      // the agent or its keeper ended by itself: the session is over, as a close would end it
      if (row && row.id === child.id && (client.agentGone || client.keeperGone)) this.tellClosed(row);
      if (!row || row.id !== child.id || !turn || turn.end !== null || turn.seq === null || turn.seq !== client.turnSequence || !client.connected || !client.turn || client.turn.running) return;
      turn.end = harnessStopReason(client.turn.stopReason ?? (client.agentGone ? "gone" : "unknown"));
      this.ledger.audit(row, "turn", turn.n, turn.end);
      this.ledger.save();
      this.events?.emit({ session: row.terminal, type: "turn_ended", turn_id: `${row.id}.${turn.n}`, stop_reason: turn.end, end_from: "acp", turn_end: "strong" });
    };
    this.watches.set(child, child.client.onChange(change));
    change();
  }
  /** The session_closed of a child whose agent or keeper ended by itself, once. */
  tellClosed(row: ToolChild): void {
    if (this.closed.has(row.terminal)) return;
    this.closed.add(row.terminal);
    this.events?.emit({ session: row.terminal, type: "session_closed" });
  }
  /** A state event, once per change of the state a parent would read (no question text: events carry facts only). */
  private tell(row: ToolChild, state: SessionState): void {
    const word = JSON.stringify({ state: state.state, turn: state.turn, on: state.on });
    if (this.told.get(row.terminal) === word) return;
    this.told.set(row.terminal, word);
    this.events?.emit({ session: row.terminal, type: "state", state: { state: state.state, turn: state.turn, ...(state.on && { on: state.on }) } });
  }
  async send(child: AcpChild, row: ToolChild, args: Record<string, unknown>) {
    const expectedMode = delegatedMode(row.harness, child.client, row.acpMode);
    if (expectedMode === null) return refuse("not_granted", "Child permission mode is not allowed.");
    const key = typeof args.key === "string" ? args.key : null;
    const accepted = (n: number, duplicate: boolean, receipt?: object) => answer("accepted", { session: row.terminal, accepted: true, turn_id: `${row.id}.${n}`, key, duplicate, ...(receipt && { receipt }) });
    if (row.held || child.client.terminalReady) return refuse("taken_over", "A person holds this child.");
    if (child.client.pending().length) return refuse("waiting_human", "A person must answer the child's card.");
    const content = contentOf(args);
    const task = String(args.task);
    const hash = key === null ? undefined : createHash("sha256").update(JSON.stringify(content?.blocks ?? task)).digest("hex");
    const duplicate = key && row.turns.find(t => t.key === key);
    if (duplicate) {
      if (duplicate.prompt_hash === undefined) return refuse("unavailable", "The original prompt was not recorded for comparison. Check the thread before sending again.");
      if (duplicate.prompt_hash !== hash) return refuse("bad_request", "This key was used for another task.");
      return duplicate.seq === null ? refuse("unavailable", "Delivery of the original prompt is unconfirmed.") : accepted(duplicate.n, true);
    }
    const unsupported = content?.unsupported(row.harness, child.client.promptContent);
    if (unsupported) return contentRefusal(unsupported);
    if (this.now() - row.created >= HARNESS_LIMITS.child_minutes * 60_000) {
      await this.acp.markTimeLimit(child.id);
      return refuse("time_limit", "This child no longer takes new work.");
    }
    if (child.client.status !== "idle" && child.client.status !== "done") return refuse("busy", "This child is not ready for a new prompt.");
    const n = (row.turns.at(-1)?.n ?? 0) + 1;
    const turn: ToolChild["turns"][number] = { key, n, seq: null, end: null, ...(hash && { prompt_hash: hash }) };
    row.turns.push(turn);
    this.ledger.save();
    const prompt = content ? [...content.acp(), ...(row.schema ? [{ type: "text", text: schemaPrompt("", row.schema).trimStart() }] : [])] : task;
    try { await child.client.submit(prompt, expectedMode); }
    catch (error) {
      if (error instanceof KeeperRequestError && [-32004,-32002,-32005].includes(error.code)) {
        row.turns = row.turns.filter(t => t !== turn);
        this.ledger.save();
      }
      if (error instanceof KeeperRequestError && error.code === -32005) return refuse("busy", "A turn or decision is already pending.");
      if (error instanceof KeeperRequestError && error.code === -32004) return refuse("not_granted", "Child permission mode changed.");
      return refuse(child.client.terminalReady ? "taken_over" : "unavailable", "Delivery could not be confirmed. Do not repeat without checking.");
    }
    turn.seq = child.client.turnSequence;
    this.ledger.save();
    const record = this.ledger.audit(row, "send", n);
    this.events?.emit({ session: row.terminal, type: "turn_started", turn_id: `${row.id}.${n}` });
    this.forget(child); this.watch(child);
    return accepted(n, false, receiptOf(record, "send", key, false, "confirmed"));
  }
  async wait(child: AcpChild, row: ToolChild, ms: number, signal: AbortSignal) {
    const { promise, resolve } = Promise.withResolvers<void>();
    const check = () => { if (row.held || child.client.terminalReady || childState(child, row).state !== "working") resolve(); };
    const off = child.client.onChange(check);
    const timer = setTimeout(resolve, ms);
    const close = () => resolve();
    const end = AbortSignal.any([signal, this.closing.signal]);
    end.addEventListener("abort", close, { once: true });
    try { if (end.aborted) close(); else check(); await promise; }
    finally { off(); clearTimeout(timer); end.removeEventListener("abort", close); }
    return row.held || child.client.terminalReady ? refuse("taken_over", "A person holds this child.") : answer("state", { session: row.terminal, state: childState(child, row, true) });
  }
  async answerQuestion(child: AcpChild, row: ToolChild, args: Record<string, unknown>, request?: Record<string, unknown>) {
    const client = child.client, session = row.terminal, id = String(args.question_id);
    const answered = () => {
      const outcome = client.questions.outcome(id);
      return outcome ? refuse("request_answered", "The request has already been resolved.", outcome) : null;
    };
    if (request && (!client.connected || client.agentGone || client.keeperGone)) return answered() ?? refuse("request_unavailable", "The request's runner is not available.");
    const expectedMode = delegatedMode(row.harness, client, row.acpMode);
    if (expectedMode === null) return refuse("not_granted", "Child permission mode is not allowed.");
    if (client.pending().length) return refuse("waiting_human", "Only a person can answer a permission request.", request ? "preset_ceiling" : undefined);
    if (row.held || client.holdGeneration !== null || client.status === "unknown") return refuse("taken_over", "ACP does not own this conversation.");
    const q = client.questions.current;
    if (request) {
      const settled = answered();
      if (settled) return settled;
      if (q?.id !== id) return refuse("request_not_found", "No request with that id is known in this thread.");
    }
    if (!q?.parent || q.id !== id) return refuse("waiting_human", "This question is not waiting for you.");
    if (request) {
      const translated = requestAnswer(request);
      if ("error" in translated) return translated;
      args = translated;
    }
    if (args.choice === undefined && args.choices === undefined && args.text === undefined) {
      const record = client.questions.handoff(q.id) ? this.ledger.audit(row, "answer", row.turns.at(-1)?.n ?? null) : null;
      return answer("state", { session, state: childState(child, row), ...(record && { receipt: receiptOf(record, "answer", null, false, "confirmed") }) });
    }
    if (args.choices !== undefined && args.choice !== undefined) return refuse("bad_request", "Supply choice or choices, not both.");
    const indices = Array.isArray(args.choices) ? args.choices : typeof args.choice === "number" ? [args.choice] : [];
    const result = await client.questions.respond(q.id, expectedMode, { indices, ...(typeof args.text === "string" ? { text: args.text } : {}) });
    if (result !== "answered") return (request && answered()) || refuse(result === "invalid" ? "bad_request" : "unavailable", "The answer was not accepted.");
    const record = this.ledger.audit(row, "answer", row.turns.at(-1)?.n ?? null);
    return answer("answered", { session, question_id: q.id, receipt: receiptOf(record, "answer", null, false, "confirmed") });
  }
  result(child: AcpChild, row: ToolChild, id: unknown, parent = true) {
    if (child.client.status === "unknown") return refuse("taken_over", "ACP does not own this conversation.");
    const state = childState(child, row, parent);
    const turn = id === undefined ? row.turns.at(-1) : row.turns.find(t => `${row.id}.${t.n}` === id);
    if (id !== undefined && !turn) return refuse("unknown_session", "Unknown turn.");
    if (!turn || state.on || turn.end === null || !child.client.connected) return answer("state", { session: row.terminal, state });
    const latest = turn.seq === child.client.turnSequence ? child.client.turn : null;
    return answer("result", { session: row.terminal, turn_id: `${row.id}.${turn.n}`, stop_reason: harnessStopReason(turn.end), end_from: "acp", answer_from: latest ? "acp" : null, turn_end: "strong", fidelity: "exact",
      final_message: latest?.text ? untrusted(row.terminal, latest.text) : null, error: latest?.error ? untrusted(row.terminal, latest.error) : null, usage: latest ? child.client.usage : null,
      model: latest && child.client.model && /^[\w.:-]+(?:\/[\w.:-]+)*$/.test(child.client.model) ? child.client.model : null });
  }
}
