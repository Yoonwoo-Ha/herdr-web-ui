/**
 * A task an agent in one pane hands to the agent in another pane of the same PC (feature "delegations"). The host keeps
 * them in memory only: a PC that restarted knows none. The host pins the target's conversation when the task is made
 * and sends it once itself, as an ordinary Chat send bound to that conversation with the task's `id` as its command
 * key, so its state is that send's task receipt (session-turn.ts):
 *
 * `sent`: the host's send is on its way. `accepted`: the target pane took the message (typed or queued).
 * `working`: the agent runs it (as the turn `turn_id` when it names one: Codex does). Then how it ended: `done`,
 * `failed` or `cancelled` as that turn did, or `unknown` when the PC cannot see the end (the agent names no turn, or
 * the send went unconfirmed). `unknown` is never a guess at success: read the target's conversation.
 * `cancelled` also ends a task cancelled before anything was typed. `released`: cancelled after typing started; the
 * delegator stopped waiting on it, and the target was not touched (its person, or the target agent, ends that turn).
 * `waiting`: the target asks its person something (an approval or a question card) while the task is not over. A
 * delegated task restricts no input to either pane.
 */
export type DelegationState = "sent" | "accepted" | "working" | "done" | "failed" | "cancelled" | "released" | "unknown";

export interface Delegation {
  readonly id: string;
  /** A worker task has a persistent journal separate from its transient send receipt. */
  readonly task_id?: string;
  /** the delegator's pane, and its agent when the roster named one */
  readonly from: string;
  readonly from_agent: string | null;
  /** the pane that runs the task */
  readonly to: string;
  readonly to_agent: string | null;
  /** the task's first line, shortened: what the cards on both panes show */
  readonly summary: string;
  readonly state: DelegationState;
  readonly waiting?: true;
  readonly turn_id?: string;
  /** why the host's send was refused before anything was typed (`failed`), as the send path named it */
  readonly refused?: { readonly code: string; readonly message: string };
  /** the delegator took the task back: no one waits on it any more */
  readonly taken_back?: true;
  /** the host's clock, in milliseconds */
  readonly created_at: number;
  readonly updated_at: number;
}

export const DELEGATION_ENDED: ReadonlySet<DelegationState> = new Set(["done", "failed", "cancelled", "released", "unknown"]);

/** Every delegation the host keeps, whole, after each change; an empty list once none is left. */
export interface DelegationsFrame {
  readonly type: "delegations";
  readonly delegations: readonly Delegation[];
}

/**
 * POST /api/delegations/create, on the host of both panes, never through another PC (`remote_unsupported`). `to` is an open pane with a verified conversation;
 * `target`, when given, is the binding of its row in sessions.list: a pane that shows another conversation by now is
 * refused. The answer comes once the host's send ended.
 */
export interface DelegateRequest {
  readonly from: string;
  readonly to: string;
  readonly target?: string;
  readonly message: string;
  /**
   * The delegator's idempotency key: the same key with the same request, from the same delegating terminal (its pane
   * may have moved, and so may the target's), answers the task it made and sends nothing, for 24 hours after that task
   * ended (DELEGATION_KEY_KEEP_MS). Another request under the key is refused.
   */
  readonly key: string;
}

/** The delegation as the host's send left it. `replayed`: the key made it before; nothing was sent this time. */
export interface DelegateAccepted {
  readonly delegation: Delegation;
  readonly replayed?: true;
}

/**
 * POST /api/delegations/cancel. `by`: the delegator's pane; a person's page names none. A task not typed yet is
 * stopped there (`cancelled`); one already typed is `released`: the delegator stops waiting, the target is not touched.
 */
export interface DelegationCancelRequest {
  readonly id: string;
  readonly by?: string;
  readonly take_back?: boolean;
}

/**
 * The header the SDK's transport, `ovis sdk` and `ovis mcp` send on each request, with the caller's own name
 * (`ovis-sdk`, `mcp:<client>`, or `sdk` when it names none): what an agent's or a script's call asks, never an Ovis
 * window's page. Such a caller cancels only the tasks of the pane it names (`by`); it says so itself, so this check is
 * cooperative.
 */
export const SDK_CLIENT_HEADER = "x-ovis-client";

/** Whether a request or socket names itself an SDK caller (SDK_CLIENT_HEADER, any name). */
export const fromSdkCaller = (headers: Pick<Headers, "get">): boolean => (headers.get(SDK_CLIENT_HEADER) ?? "").trim() !== "";

export const DELEGATIONS_PATH = "/api/delegations";
export const DELEGATE_PATH = "/api/delegations/create";
export const DELEGATION_CANCEL_PATH = "/api/delegations/cancel";
/** The longest a delegations read may wait for a change (`wait_ms`). */
export const DELEGATION_WAIT_MAX_MS = 60_000;
/** How long the host remembers a delegator's key after its task ended. */
export const DELEGATION_KEY_KEEP_MS = 24 * 60 * 60_000;

/** A delegation the delegator cannot make or change. Each code is answered before anything is typed. */
export const DELEGATION_REFUSALS = {
  self: "A pane cannot delegate to itself.",
  loop: "That pane is already working on a task from this one, directly or through others: a delegation back would loop.",
  key_reused: "This key belongs to another task. Use a new key for a new task.",
  closed: "The delegating pane closed while the task was being made. Nothing was sent.",
  remote_unsupported: "Delegate and cancel on the PC both panes run on: a task is not made or cancelled through another PC yet.",
  access: "This caller can no longer drive this PC (revoked, or watch only now). Nothing was changed.",
  target_required: "This pane offers no verified target. Use Terminal for it.",
  waiting: "The target is asking its person something. Delegate after they answer it.",
  not_found: "This PC knows no such delegated task (it may have restarted, or the task ended long ago).",
  not_delegator: "Only the pane that delegated this task, or a person, can cancel it.",
  limit: "Too many delegated tasks, or requests for them, on this PC right now (ended ones stay listed for ten minutes). Try again later.",
} as const;
export type DelegationRefusal = keyof typeof DELEGATION_REFUSALS;
