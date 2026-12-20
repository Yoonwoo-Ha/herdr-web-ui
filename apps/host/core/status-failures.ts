import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import type { CompletionTracker } from "../panes/completion.ts";
import type { StatusRoster } from "./status-roster.ts";
import type { TurnHistory } from "./status-turns.ts";

interface FailureSources {
  roster: Pick<StatusRoster, "agent" | "lifetime" | "beginRead">;
  turns: TurnHistory;
  completions: Pick<CompletionTracker, "current" | "failure">;
  waiting(id: string): boolean;
  promptAt(id: string): number | null;
  show(id: string, status: AgentStatus): void;
  clearAlert(id: string): void;
  notify(id: string): void;
}

interface BoundFailure {
  rest: number;
  agent: string | null;
  /** Discovery can read the file before the hub accepts the matching roster. */
  lifetime: number | undefined;
}

/**
 * A hook can tell us about an error before the terminal is ready again.
 * It changes the display and alerts only. A transcript can later confirm the
 * failed rest. Neither source should alert twice or through a live question.
 *
 * This object has read-only access to completion state and no input queue.
 */
export class StatusFailures {
  private readonly bound = new Map<string, BoundFailure>();

  constructor(private readonly source: FailureSources) {}

  reset(): void { this.bound.clear(); }
  forget(id: string): void { this.bound.delete(id); }

  /** A transcript can be the first evidence of an occupant. Record who
   * supplied the failure even when this pane has no roster generation yet. */
  fromTranscript(id: string, agent: string): void {
    const { completions, roster } = this.source;
    const rest = completions.failure(id);
    if (rest === undefined || this.bound.get(id)?.rest === rest) return;
    const lifetime = roster.agent(id) === agent ? roster.lifetime(id) : undefined;
    this.bound.set(id, { rest, agent, lifetime });
  }

  /** A confirmed failure belongs to one uninterrupted stay of the agent. */
  tracked(id: string, mode: "active" | "passive" | "frame", observed = this.source.roster.agent(id)): boolean {
    const { completions, roster } = this.source;
    const rest = completions.failure(id);
    if (rest === undefined) {
      if (mode !== "passive") this.forget(id);
      return false;
    }
    const agent = observed ?? null;
    const lifetime = roster.lifetime(id);
    const bound = this.bound.get(id);
    if (bound?.rest === rest) {
      if (bound.lifetime === undefined) {
        if (mode === "frame" && !lifetime) return true;
        if (mode === "active") bound.lifetime = lifetime;
        return bound.agent === agent;
      }
      return bound.agent === agent && bound.lifetime === lifetime;
    }
    if (mode !== "passive") this.bound.set(id, { rest, agent, lifetime });
    return true;
  }

  told(id: string) { return this.source.turns.get(id)?.failure; }

  /** Preserve a permission or question the program itself reports. */
  display(id: string, status: AgentStatus): AgentStatus {
    return status !== "blocked" && this.told(id) ? "idle" : status;
  }

  tell(id: string, agent: "claude" | "codex", thread?: string): void {
    const { completions, turns, roster } = this.source;
    const status = completions.current(id);
    turns.forPane(id).failure = {
      observed: roster.beginRead(), agent, ...(thread === undefined ? {} : { thread }),
      rested: isAgentAtRest(status), notified: false,
    };
    this.source.show(id, status ?? "idle");
    this.notifyTold(id);
  }

  private waiting(id: string): boolean {
    return this.source.waiting(id) || this.source.completions.current(id) === "blocked";
  }

  notifyTold(id: string): void {
    const turn = this.source.turns.get(id);
    if (!turn?.failure || turn.failure.notified || this.waiting(id)) return;
    turn.failure.notified = true;
    turn.heldFailure = undefined;
    this.source.clearAlert(id);
    this.source.notify(id);
  }

  /** Bind a deferred alert to the rest and prompt that actually failed. */
  announceRest(id: string): void {
    const { completions, turns } = this.source;
    const rest = completions.failure(id);
    if (rest === undefined || completions.current(id) !== "idle") return;
    const turn = turns.forPane(id);
    if (turn.failure) { this.notifyTold(id); return; }
    if (turn.notifiedRest === rest) return;
    if (this.waiting(id)) {
      turn.heldFailure = { rest, promptAt: this.source.promptAt(id) };
      return;
    }
    turn.heldFailure = undefined;
    turn.notifiedRest = rest;
    this.source.notify(id);
  }

  prompt(id: string, at: number | null): void {
    const turn = this.source.turns.get(id);
    if (!turn?.heldFailure || at === null) return;
    const held = turn.heldFailure.promptAt;
    if (held === null || at > held) turn.heldFailure = undefined;
  }

  /** Recheck all other reasons for waiting, including a replacement card. */
  release(id: string): void {
    this.notifyTold(id);
    const turn = this.source.turns.get(id);
    if (!turn?.heldFailure) return;
    if (turn.heldFailure.rest !== this.source.completions.failure(id)) turn.heldFailure = undefined;
    else if (!this.waiting(id)) this.announceRest(id);
  }
}
