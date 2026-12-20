import { closeSync, openSync, readSync } from "node:fs";
import { isAgentAtRest, isAgentBusy } from "../../../packages/protocol/agent-status.ts";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import { plain } from "../agents/claude/claude-subagent-files.ts";
import type { TurnEvent } from "../approvals/hub.ts";

/** Only a known legacy "unknown" may be a rest. Never use this for input admission. */
export const possibleRest = (status: AgentStatus): boolean => isAgentAtRest(status) || status === "unknown";

type Stop = { kind: "claude" | "copilot"; path: string; id: string; size: number };
type Failure = { observed: number; agent: "claude" | "codex"; thread?: string; rested: boolean; notified: boolean };
type CodexTurn = { prompt: string | null; thread: string | undefined; failed: boolean; afterFailure: boolean };
const PROMPT_MEMORY = 16;
const remember = (before: Set<string>, more: string[]) => new Set([...before, ...more].slice(-PROMPT_MEMORY));

/**
 * Evidence scoped to one occupant. Moving a pane transfers this record once.
 * Closing it or selecting a different conversation discards the whole record.
 * Reports decide delivery, while early failures only affect display and alerts.
 */
export class PaneTurn {
  heard: AgentStatus | undefined;
  restedOnTranscript = false;
  stopped: Stop | undefined;
  copilotPrompted = false;
  failure: Failure | undefined;
  codex: CodexTurn | undefined;
  claudeFailed = false;
  /** A card or background task has precedence over a failed turn's alert. */
  heldFailure: { rest: number; promptAt: number | null } | undefined;
  notifiedRest: number | undefined;

  // Claude can queue several prompts before a single Stop. Keep late Stops
  // separate from the one prompt still eligible to report a late failure.
  private open: (string | null)[] = [];
  private dropped = new Set<string>();
  private notified = new Set<string>();
  private lateFailure: string | undefined;

  /** A snapshot can precede a hook. Only a live event ends pending prompts. */
  hear(agent: string | null | undefined, status: AgentStatus, event: boolean): void {
    if (agent !== "claude" || status !== "working") this.restedOnTranscript = false;
    if (this.stopped && (agent !== this.stopped.kind || status !== "working" || event)) this.stopped = undefined;
    if (agent !== "claude") {
      this.open = [];
      this.dropped.clear();
      this.notified.clear();
      this.lateFailure = undefined;
    } else if (event && status === "working") this.lateFailure = undefined;
    else if (event) {
      const open = this.open.filter((prompt): prompt is string => prompt !== null);
      this.open = [];
      if (!possibleRest(status)) this.lateFailure = undefined;
      else if (open.length) this.lateFailure = open.at(-1);
      if (open.length) this.dropped = remember(this.dropped, open);
    }
    // Copilot keeps the prompt through a permission question.
    if (agent !== "copilot" || (event && possibleRest(status))) this.copilotPrompted = false;
    this.heard = agent === "claude" || agent === "copilot" ? status : undefined;
  }

  report(agent: string | null, status: AgentStatus, read = Infinity): void {
    const failure = this.failure;
    if (!failure || read < failure.observed) return;
    if (failure.agent !== agent || (failure.rested && isAgentBusy(status))) this.failure = undefined;
    else if (possibleRest(status)) failure.rested = true;
  }

  /** A queued successor stays open when the preceding prompt stops or fails. */
  claudeHook(event: TurnEvent): "began" | "stop" | "failed" | "earlier-failure" | "ignore" {
    const { prompt } = event;
    if (event.turn === "began") {
      // A hook can be delivered twice. Two anonymous prompts can genuinely
      // be different, but a named prompt cannot join the queue twice.
      if (prompt !== null && (this.open.includes(prompt) || this.dropped.has(prompt) || this.notified.has(prompt))) return "ignore";
      this.lateFailure = undefined;
      this.failure = undefined;
      this.heldFailure = undefined;
      this.open.push(prompt);
      return "began";
    }
    const at = this.open.indexOf(prompt);
    if (event.failed) {
      if (prompt !== null) {
        if (at < 0 && (this.open.length > 0 || this.lateFailure !== prompt)) return "ignore";
        if (this.notified.has(prompt)) return "ignore";
        this.notified = remember(this.notified, [prompt]);
      } else if (this.failure) return "ignore";
      if (at >= 0 && at < this.open.length - 1) return "earlier-failure";
      return !this.claudeFailed || at >= 0 ? "failed" : "ignore";
    }
    if (at < 0 && prompt !== null && this.dropped.has(prompt)) return "ignore";
    if (at >= 0) {
      const taken = this.open.splice(0, at + 1);
      // The stopped prompt can continue if a different hook vetoes Stop.
      // Earlier prompts it took in have no Stop left to contribute.
      if (at > 0) this.dropped = remember(this.dropped, taken.slice(0, at).filter((id): id is string => id !== null));
    }
    return this.open.length ? "ignore" : "stop";
  }

  codexHook(event: TurnEvent, thread: string | undefined, failed: boolean): "resumed" | "failed" | "ignore" {
    const previous = this.codex;
    const { prompt } = event;
    if (event.turn === "began") {
      if (prompt !== null && previous?.prompt === prompt && previous.thread === thread) return "ignore";
      this.codex = { prompt, thread, failed: false, afterFailure: failed };
      this.heldFailure = undefined;
      if (!this.failure) return "ignore";
      this.failure = undefined;
      return "resumed";
    }
    if (!event.failed || (previous?.prompt != null && prompt !== previous.prompt) || previous?.failed) return "ignore";
    this.codex = { prompt, thread, failed: true, afterFailure: false };
    return !failed || previous?.afterFailure ? "failed" : "ignore";
  }
}

/** Read-only lookups never create a record on a passive roster read. */
export class TurnHistory {
  private readonly panes = new Map<string, PaneTurn>();

  get(id: string) { return this.panes.get(id); }
  reset(): void { this.panes.clear(); }
  forget(id: string): void { this.panes.delete(id); }

  forPane(id: string): PaneTurn {
    let turn = this.panes.get(id);
    if (!turn) this.panes.set(id, turn = new PaneTurn());
    return turn;
  }

  moved(from: string, to: string): void {
    const turn = this.panes.get(from);
    if (turn && from !== to) { this.panes.delete(from); this.panes.set(to, turn); }
  }

  checkStops(resume: (id: string) => void): void {
    for (const [id, turn] of this.panes) if (turn.stopped && answeredAfterStop(turn.stopped)) resume(id);
  }
}

/**
 * Another hook may keep a turn going after Stop. Look only at complete new
 * entries, in bounded chunks, before the delayed completion alert is sent.
 */
const WENT_ON_READ = 256 * 1024;
function answeredAfterStop(mark: Stop): boolean {
  const file = plain(mark.path);
  if (file === null || file.id !== mark.id || file.size <= mark.size) return false;
  const bytes = Buffer.alloc(Math.min(file.size - mark.size, WENT_ON_READ));
  let fd: number | undefined;
  let length: number;
  try {
    fd = openSync(mark.path, "r");
    length = readSync(fd, bytes, 0, bytes.length, mark.size);
  } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
  const end = bytes.lastIndexOf(10, length - 1) + 1;
  if (!end) return length === WENT_ON_READ;
  mark.size += end;
  const answer = mark.kind === "claude" ? "assistant" : "assistant.turn_start";
  return bytes.toString("utf8", 0, end).split("\n").some(line => {
    try { return (JSON.parse(line) as { type?: unknown }).type === answer; } catch { return false; }
  });
}
