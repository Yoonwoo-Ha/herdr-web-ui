import type { SessionHistoryAgent } from "./session-history.ts";

/**
 * The move of this PC's whole herdr session to herdr-core (docs/runtime-move.md): all of it or
 * nothing. herdr itself is never closed or changed by a move; agents Ovis ends there are reopened on
 * their own conversation in their own pane if the move cannot finish.
 */

/** A tab's panes as herdr splits them: a pane, or a split whose `first` side is left (`right`) or on top (`down`). */
export type MoveNode = { pane: string } | { split: "right" | "down"; ratio: number; first: MoveNode; second: MoveNode };

/**
 * What becomes of one pane:
 * - `resume`: an idle agent whose conversation this PC's stores list; it is ended in herdr and reopens on it.
 *   `ended`: the person ended it already (the pane is a shell again and still names the conversation).
 * - `fresh`: an idle agent whose conversation cannot be told; it is ended in herdr and starts new in the same folder.
 * - `shell`: a shell with nothing running in front; a new shell starts in the same folder.
 * - `busy`: an agent at work or waiting for an answer, or a shell running a command: nothing moves until it is done.
 * - `needs_you`: an agent Ovis cannot end by itself (its input line cannot be read, so the exit could send
 *   text typed there); the person ends it, then the move can go and reopens its conversation.
 */
export type MoveVerdict =
  | { kind: "resume"; agent: SessionHistoryAgent; session_id: string; argv: string[]; ended: boolean }
  | { kind: "fresh"; agent: string; session_id?: string }
  | { kind: "shell" }
  | { kind: "busy"; reason: "agent_working" | "agent_waiting" | "command_running"; agent: string | null; command: string | null }
  | { kind: "needs_you"; agent: string };

export interface MovePane {
  pane_id: string;
  /** Origin identity and a fingerprint of the reported conversation, including during a wait. */
  terminal_id?: string;
  conversation?: string | null;
  cwd: string | null;
  /** the name the person gave the pane, else null */
  name: string | null;
  verdict: MoveVerdict;
}

export interface MoveTab {
  tab_id: string;
  name: string;
  root: MoveNode;
}

export interface MoveWorkspace {
  workspace_id: string;
  name: string;
  tabs: MoveTab[];
}

/** A migration condition shown before herdr's session is rebuilt on herdr-core. */
export type MoveReadinessCode =
  | "active_panes"
  | "agent_needs_you"
  | "fresh_start"
  | "home_folder"
  | "session_not_reopened"
  | "scrollback_not_moved"
  | "pane_history_controls_change"
  | "herdr_plugins_unavailable"
  | "agent_status_may_be_less_detailed";

export interface MoveReadiness {
  /** Conditions that keep the move waiting until the pane changes. */
  blockers: MoveReadinessCode[];
  /** Differences the person should know before confirming the move. */
  warnings: MoveReadinessCode[];
}

export interface MovePlan {
  workspaces: MoveWorkspace[];
  panes: MovePane[];
  /** no pane is `busy` or `needs_you`: the move can go now */
  ready: boolean;
  /** explicit migration conditions, absent in plans from older Ovis versions */
  readiness?: MoveReadiness;
  /** changes whenever anything the plan shows changes: a start names the plan it was shown */
  revision: string;
}

/**
 * Why no move is offered: the server does not serve herdr, the PC has no herdr-core or the runtime
 * cannot be switched from here, or the Herdr app is installed and may arrange the core itself.
 * `no_herdr_tui`: the desktop app's import finds no herdr on this PC, or none answering on the socket it found.
 * `herdr_socket_link`: herdr's socket file is itself a link, so the import could not share its lock with an Ovis serving that herdr.
 */
export type MoveUnavailable = "not_herdr" | "no_herdr_core" | "runtime_locked" | "herdr_app" | "no_herdr_tui" | "herdr_socket_link";

/**
 * Where the move is: `idle` (none asked for), `waiting` (asked for; it goes by itself once no pane is
 * busy), `moving` (ending agents, then building everything on herdr-core), `done` (the runtime is
 * switching to herdr-core), `rolled_back` (it could not finish: everything Ovis did is undone, `reason`
 * says why; `left` names the agents it could not reopen in herdr and why), `interrupted` (a server
 * stopped mid-move, or its switch did not complete: see `left`, and MoveReopenOffer). `uncleared`: the rollback could not
 * confirm that what the move started on its destination is gone, so some of it may still run there.
 */
export type MoveStatus =
  | { state: "idle" }
  | { state: "waiting"; revision: string; stopping?: MoveStopping[] }
  | { state: "moving"; step: "ending_agents" | "building" | "starting_agents" | "switching"; done: number; total: number }
  | { state: "done" }
  | { state: "rolled_back"; reason: string; left: MoveLeft[]; uncleared?: true }
  | { state: "interrupted"; reason: string; left: MoveLeft[]; uncleared?: true; reopen?: MoveReopenOffer };

/**
 * An agent a move could not leave where it was. An interrupted move's `why` is what the herdr-core it went to lists of
 * the terminal recorded for it: `running_on_herdr_core` (that agent's own program in front there), `herdr_core_copy_ended`
 * (no terminal at that address, or it finished), or `herdr_core_unknown` (a shell in front included); `unchecked` where
 * nothing was looked at; once the person reopened it, `reopened`, `reopen_unconfirmed` (asked, and its start never
 * confirmed: it may run in herdr) or `start_failed: …`.
 */
export interface MoveLeft {
  pane_id: string;
  agent: string;
  why: string;
}

/**
 * The agents of the interrupted move `move` (its journal's id) Ovis may reopen in their own herdr panes: each copy on
 * herdr-core ended, the move made from the herdr socket this server serves, its pane a plain shell, and no herdr pane
 * naming its conversation (what agentLaunch's live-pane check refuses). POST /api/runtime/move/reopen names the move and the panes shown (MoveReopenRequest); the server reopens
 * only those still offered when it looks again under the move's lock, each once, and none of another move.
 */
export interface MoveReopenOffer {
  move: string;
  panes: string[];
}

export type MoveReopenRequest = MoveReopenOffer;

/** How many of the asked agents started in herdr, how many herdr refused, and how many starts were never answered. */
export interface MoveReopenResponse {
  reopened: number;
  failed: number;
  unconfirmed: number;
}

/**
 * Terminals earlier moves built on herdr-core that still run there, the runtime having been switched
 * back to herdr: a move now would build a second copy beside them, so none starts until they are gone.
 * `checked: false`: herdr-core could not be asked, and no move starts until it can be.
 * Of the moves this server ran (its journals name them): `shells`, how many have a plain interactive
 * shell in front, which POST /api/runtime/move/end-previous may end after a confirm; `running`, those
 * with anything else in front (`command`, `?` when the core names none), which Ovis never ends.
 * `others`: live terminals of moves another Ovis made to the same herdr-core, never ended from here.
 */
export interface MoveLeftOnCore {
  checked: true;
  shells: number;
  running: { command: string; cwd: string }[];
  others: number;
}

export type MovePrevious = { checked: false } | MoveLeftOnCore;

/**
 * `install`: no herdr-core is on this PC, and Ovis can install that version itself
 * (POST /api/runtime/move/install); once it is in, the move is offered. `previous`: what earlier
 * moves left running on herdr-core, absent when herdr-core said nothing is.
 * `mode: "import"`: the desktop app's server, which serves its own herdr-core: the same plan, wait and rollback bring
 * herdr's session into that core, with no runtime switch at the end. Its earlier imports' terminals are the person's
 * work in the app, so it never names them as `previous` and refuses a second copy beside them. Absent: the move.
 * A finished import offers another plan only when the held core has no earlier imported terminals.
 */
export type MovePlanResponse = ({ available: true; plan: MovePlan; previous?: MovePrevious; can_import_again?: true } | { available: false; reason: MoveUnavailable; install?: { version: string } }) & { status: MoveStatus; mode?: "import" };

/**
 * POST /api/runtime/move/end-previous with no token: the shells it would end (this server's own moves',
 * a plain shell in front), under a token for exactly those terminals. With the token: each of them that
 * is still that terminal with a plain shell in front is ended, read again right before; one that changed
 * is skipped, and a list that is no longer the one shown is refused (`changed`), so the person is asked
 * again. None is ever added.
 */
export interface MoveEndPreviousOffer {
  token: string;
  shells: { cwd: string }[];
}

export interface MoveEndPreviousRequest {
  token?: string;
}

/** What the confirm ended and skipped, and what is left there. */
export interface MoveEndPreviousResponse {
  ended: number;
  skipped: number;
  previous: MovePrevious | null;
}

/**
 * A shell pane the waiting move sent Ctrl+C to (POST /api/runtime/move/stop) whose command still runs;
 * `force`: a few seconds have passed since, so SIGTERM to that pane's foreground process group may follow.
 */
export interface MoveStopping {
  pane_id: string;
  force: boolean;
}

/**
 * POST /api/runtime/move/stop, only while the move waits and only for a shell pane running a command:
 * Ctrl+C into that pane's input lane, or with `force`, once offered, SIGTERM to its foreground process group.
 * `command`: the one the person was shown (the verdict's); another one running there now is not ended.
 */
export interface MoveStopRequest {
  pane_id: string;
  force?: boolean;
  command?: string;
}

/**
 * POST /api/runtime/move/stop-all with no token: the running commands End all and move now would end,
 * under a token for exactly that list. With the token: Ctrl+C to each, refused (`changed`) when the
 * list is no longer the one shown, so the person is asked again.
 */
export interface MoveStopAllOffer {
  token: string;
  panes: { pane_id: string; command: string }[];
}

export interface MoveStopAllRequest {
  token?: string;
}

/** POST /api/runtime/move: the plan's revision as shown. Busy panes make it wait; DELETE cancels a wait. */
export interface MoveStartRequest {
  revision: string;
}

/** GET what the one-time move suggestion needs beyond the plan, POST its answer (apps/web/src/components/MoveSuggestion.tsx) */
export const MOVE_SUGGESTION_PATH = "/api/runtime/move-suggestion";

/**
 * `answered`: a device of this PC answered the suggestion (a marker in the state folder, never taken back). `tried`: this
 * PC's server kept a journal of a move, set aside or not; a move cancelled or failed before its journal does not count.
 */
export interface MoveSuggestionFacts {
  answered: boolean;
  tried: boolean;
}

/** POST's answer: the marker is there */
export interface MoveSuggestionAnswered {
  answered: true;
}
