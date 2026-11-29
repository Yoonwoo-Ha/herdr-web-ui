import type { InterruptOutcome, SessionRef, SessionState, Wire } from "../../../shared/harness-contract.generated.ts";
import type { refuse } from "../../../shared/harness-tool.ts";
import type { ToolChild } from "../ledger.ts";
import type { Run, RunStore } from "../runs.ts";

export type Refusal = ReturnType<typeof refuse>;
export interface Interrupted { readonly outcome: InterruptOutcome; readonly turn_id: string | null }
/** One open asked of a driver, after the hub checked every rule that does not depend on the wire. */
export interface Launch {
  readonly run: Run;
  readonly kind: string;
  readonly cwd: string;
  readonly key: ReturnType<RunStore["reserve"]>;
  readonly args: Record<string, unknown>;
  /** null while the run may still open this child; the refusal once its grant changed or its time ran out */
  readonly regranted: () => Refusal | null;
}
/**
 * One wire's way to drive a child (FAP design 2.2): the hub keeps every rule (tokens, depth, ownership, limits, audit)
 * and asks the driver of the child's ledger row (`drive`) for the rest, so it has no `if drive === ...`.
 */
export interface SessionDriver {
  readonly wire: Wire;
  /** whether this wire can open the harness on this PC now */
  opens(kind: string): boolean;
  /** opens the child and puts its row in the ledger, or refuses; the hub writes the audit row and binds the token */
  open(launch: Launch): Promise<ToolChild | Refusal>;
  /** false once the child's session has ended */
  ready(row: ToolChild, signal: AbortSignal): Promise<boolean>;
  ref(row: ToolChild): SessionRef;
  state(row: ToolChild, parent: boolean): Promise<SessionState>;
  send(row: ToolChild, args: Record<string, unknown>): Promise<object>;
  answer(row: ToolChild, body: Record<string, unknown>): Promise<object>;
  /** waits until the child is not working, needs its parent or a person, or `ms` passed */
  wait(row: ToolChild, ms: number, signal: AbortSignal): Promise<object>;
  result(row: ToolChild, turn: unknown): Promise<object>;
  /** stops the running turn and keeps the session; presses or sends nothing when no turn is proven to run (FAP design 4.3) */
  interrupt(row: ToolChild, turn: unknown): Promise<Interrupted | Refusal>;
  /** ends the child, or refuses (a person holds it); the hub then drops its row */
  close(row: ToolChild, signal: AbortSignal): Promise<Refusal | null>;
}
