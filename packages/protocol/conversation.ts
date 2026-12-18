// The chat lens's conversation as GET /api/pane/conversation answers it, and the side questions asked beside it.
import type { PaneContext } from "./protocol.ts";

/** Repeated full snapshots let a late Chat join and expire if the foreground session can no longer be proved. */
export const PREVIEW_REPLAY_MS = 1000;

function awaitingReply(turn: ConversationTurn | undefined): boolean {
  const tail = turn?.parts.at(-1);
  return turn?.role === "user" || tail?.kind === "thinking" || tail?.kind === "tool"
    || (tail?.kind === "text" && tail.phase === "commentary");
}

export { awaitingReply as awaitingClaudeReply, awaitingReply as awaitingCodexReply };

/** One turn of a structured agent conversation (the chat lens source). */
export interface ConversationTurn {
  role: "user" | "assistant";
  ts: string | null;
  /** Last recorded assistant activity, never the next user's timestamp. */
  end_ts?: string | undefined;
  /**
   * The store row each text part was read from, in the parts' order (Hermes's message ids): a search
   * match is found by the row its words are in, wherever a page boundary split the turn.
   */
  text_rows?: number[];
  parts: ConversationPart[];
}

/** Evidence of skill activity, not a claim that the skill's workflow completed. */
export interface SkillActivity {
  name: string;
  evidence: "invocation" | "instructions";
  status: "requested" | "loaded" | "failed";
  path?: string;
}

export type ConversationPart =
  /** `failed`: a request the agent recorded as failed (pi-family `stopReason: "error"`); `text` is "Error: " and its error.
   *  A later part of the same turn is a later request; nothing records whether it was an automatic retry. */
  | { kind: "text"; text: string; phase?: "commentary" | "final_answer"; failed?: true }
  /** the agent's reasoning block; the client folds it and shows it only on request */
  | { kind: "thinking"; text: string }
  | { kind: "skill"; skill: SkillActivity }
  /** `error`: the call failed (the agent recorded it so, or its output says a command exited non-zero) */
  | {
    kind: "tool"; name: string; summary: string; input: string; output: string; error?: boolean;
    /** Hermes could not load a tool-call list whose arguments exceeded its page limit. */
    arguments_omitted?: true;
    /** File changes reported by ACP, separate from the call arguments and text output. */
    edits?: { path: string; before: string; after: string }[];
    skill?: SkillActivity;
    /** set when `output` was cut: an opaque ref for GET /api/pane/conversation/tool-output, and the whole output's length */
    output_ref?: string; output_size?: number;
    /** images the call returned (pi reads a picture into the result); same fetch as a user image */
    images?: { media_type: string; ref: string }[];
    /** the agent's own id for the call, when available (Claude `tool_use.id`, Codex `call_id`, gjc `toolCall.id`, OpenCode `id`) */
    call_id?: string;
    /**
     * What the transcript itself records of the call's outcome, never guessed from its output text.
     * Claude: `pending` until its tool_result, then `ok`, or `error` when the result is flagged so.
     * Codex: `pending` until its output record, then absent (it records no failure flag: done, outcome
     * unknown). OpenCode: `pending` while waiting or running, then `ok` or `error` as it records the call.
     * Absent for other agents and older servers.
     */
    state?: "pending" | "ok" | "error";
  }
  /** A native Claude/Codex user image, addressed by an opaque ref and fetched on demand: GET /api/pane/conversation/image?pane_id=…&ref=… */
  | { kind: "image"; media_type: string; ref: string }
  /** the summary a compaction left; the conversation before it is what it sums up. The token counts are present only
   *  where the record states them (pi-family `tokensBefore`/`tokensAfter`, OmO's `details.structuralYield.savedTokens`). */
  | { kind: "compact"; text: string; tokens_before?: number; tokens_after?: number; tokens_saved?: number }
  /** a message the agent's runtime put in the user's seat (gjc's background-job result): it starts a turn, nobody typed it.
   * `source`: the runtime's name for it (pi's customType, e.g. "async-result", "irc:incoming", "omo-model-profile:unavailable") */
  | { kind: "notice"; text: string; source?: string }
  /** a shell command the user ran without the model (Claude Code's `!` bash mode), and what it printed: no stdout or
   * stderr until the agent records them */
  | { kind: "shell"; command: string; stdout?: string; stderr?: string }
  /** OmO's background tasks that ended, as OmO reported them back to the agent, or a Claude Code subagent that ended (its task notification): it starts a turn, nobody typed it */
  | { kind: "task_result"; tasks: OmoTaskResult[] }
  /** OmO's goal waiting on background work before it continues on its own (its `goal-cache-warmup`
   * record): a turn of its own while it is the conversation's last, gone once it resumes or anything
   * else follows. `due_at`: when OmO continues if nothing wakes it first */
  | { kind: "goal_wait"; due_at: string; waiting_on: GoalWaitSources };

/** What an OmO goal's wait waits on, by kind: background tasks, monitors, background terminals, DAG runs and detached code cells. */
export interface GoalWaitSources {
  tasks: number;
  monitors: number;
  terminals: number;
  dags: number;
  cells: number;
}

/** One OmO background task that ended (the `senpi-task.completion` OmO wakes its agent with). */
export interface OmoTaskResult {
  id: string;
  /** the summary the `task` call gave it, else its name, else the agent it ran as, else its id */
  title: string;
  /** the agent type or category it ran as */
  agent: string | null;
  model: string | null;
  /** `failed`: OmO reported an error (its `result` says which) */
  status: "completed" | "failed" | "cancelled";
  duration_ms: number | null;
  turns: number | null;
  tool_calls: number | null;
  tokens: number | null;
  /** the task's last answer, or why it failed; at most 16,000 characters, `result_cut` when there was more */
  result: string;
  result_cut?: boolean;
}

/** Latest model settings actually recorded by this agent. */
export interface ConversationMetadata {
  model: string | null;
  /** Recorded reasoning effort / thinking level; null means not reported. */
  reasoning_effort: string | null;
  /**
   * How much of the model's context the last request filled, in tokens; absent until a
   * response reports its usage. `window` is null when the transcript does not say it.
   */
  context?: PaneContext | undefined;
  /**
   * The provider the conversation runs at, as omp, omo, gjc and pi name it (`anthropic`,
   * `openai-codex`): set by a model change and by each answer, absent when none is named.
   */
  provider?: string;
  /**
   * Claude Code's permission mode (`default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`, `dontAsk`), as its
   * transcript last recorded it or, for a Claude Ovis started, its hooks last told: absent when neither said it. For a
   * Codex Ovis started, `plan` while its own server says the thread is in Plan mode, else absent.
   */
  permission_mode?: string;
}

/** One page a Claude Code session published with its Artifact tool: its claude.ai URL, the title of its latest publish (else the published file's name) and when that was. */
export interface ClaudeArtifact {
  url: string;
  title: string | null;
  at: string | null;
}

/** One question of an OMP `/btw` side conversation and its answer, as OMP saved it; `at` is when it was asked. */
export interface OmpBtwExchange {
  question: string;
  answer: string;
  status: "running" | "complete" | "cancelled" | "error" | "interrupted";
  error: string | null;
  at: string;
}

/** One OMP `/btw` topic: its first question, the follow-ups asked in it, and the title OMP gave it if any. */
export interface OmpBtwTopic extends OmpBtwExchange {
  id: string;
  title: string | null;
  follow_ups: OmpBtwExchange[];
}

/** GET /api/pane/btw: at most a megabyte; `more` says a cap (topics, follow-ups, size, or a folder too long to list) left some out. */
export interface OmpBtwHistory {
  topics: OmpBtwTopic[];
  more: boolean;
}

/** POST /api/pane/side-question */
export interface SideQuestionRequest {
  pane_id: string;
  question: string;
  /** a follow-up in the side conversation an earlier answer named */
  thread?: string;
}

/**
 * The answer to a side question. `via`: `fork`, a copy of the conversation asked and thrown away; `agent`, the agent's
 * own side question (agy's /btw); `summary`, a new conversation given a short summary of this one (agy when its
 * terminal cannot take /btw now).
 */
export interface SideQuestionAnswer {
  answer: string;
  via: "fork" | "agent" | "summary";
  /**
   * the side conversation kept for follow-ups until the card closes, 30 minutes pass without a question, the server
   * keeps more than eight (the one asked longest ago goes, its card open or not: its next follow-up is answered 410), or
   * the server starts again; null where none is kept, the copy thrown away as soon as it answered. A client from before
   * this field reads none.
   */
  thread?: string | null;
}

/**
 * GET /api/pane/conversation: native conversation with settings, or scrollback fallback.
 * A refresh may echo history_id as a query parameter to identify the view it would retain on failure.
 */
/** local patch 29: see ConversationResponse.codex_hold */
export interface CodexHold { history_id: string; why: "draft" | "question" | "working" }

export interface ConversationResponse {
  /** Grok/Agy latest native turn; display feedback only, never input-delivery authority. */
  activity?: "thinking" | "working" | "idle";
  /** Stable across appends; changes on transcript replacement or native context clear. */
  history_id?: string;
  /**
   * The PC's clock as it answered, which the turns' times are on (ISO time): the browser's clock runs
   * ahead of it by no more than the time the answer was in hand less this. Absent on a scrollback
   * fallback and from older bridges. A 200 and a 304 also carry it as the `x-server-time` header.
   */
  server_time?: string;
  source: "dsh-transcript" | "kiro-transcript" | "copilot-transcript" | "grok-transcript" | "agy-transcript" | "muse-transcript" | "letta-transcript" | "kimi-transcript" | "claude-transcript" | "omp-transcript" | "omo-transcript" | "gjc-transcript" | "gemini-transcript" | "pi-transcript" | "cmd-transcript" | "codex-transcript" | "devin-transcript" | "opencode-transcript" | "hermes-transcript" | "scrollback";
  turns: ConversationTurn[];
  metadata?: ConversationMetadata;
  /**
   * `metadata` was read off the agent's own screen: a conversation not begun, a Codex that has
   * reported no session (whose scrollback answer carries `metadata` only so), or an Antigravity
   * conversation, whose ledger never records the model. No file records it and the pane's output
   * can change it, so the chat re-reads on terminal output.
   */
  screen?: true;
  /**
   * On a scrollback answer to a refresh that named the history shown (`history_id`): the reader lost
   * its proof of the conversation without seeing it end. Keep the turns shown, append nothing, and
   * read again on the pane's next activity rather than on a timer.
   */
  recovery?: "waiting";
  /**
   * On a scrollback answer for a Copilot pane on Linux: its one Copilot process was not started with
   * `--ui-server`, and Chat could not bind its session from the files and herdr's report; starting it
   * with the flag may help.
   */
  hint?: "copilot_ui_server";
  /**
   * On a scrollback answer: why the pane's conversation could not be read, where the reason is one the
   * chat can put in plain words. `not_found`: the agent has not recorded a conversation the reader can
   * tie to this pane (normal before its first message). `no_reader`: no reader for this pane's program
   * (a plain shell reads so too; the chat tells them apart by the pane's agent). `unreadable`: the file it
   * was read from is gone, or could not be read. `no_folder`: herdr gave the pane
   * no folder. `no_integration`: an agent whose session only herdr's integration for it reports (OpenCode, Grok),
   * and that integration is not installed on this PC. Absent for any other reason, and from older bridges.
   */
  unavailable?: "not_found" | "no_reader" | "unreadable" | "no_folder" | "no_integration";
  /**
   * local patch 29: on a scrollback answer for a Codex pane, that the conversation last read for it (`history_id`) may
   * still be the one in front: the same Codex process is, no other thread shows in its status line, and its screen
   * differs from the rollout for a passing reason (`why`). The chat may keep that conversation shown, marked as being
   * checked, and only while each answer says so again; nothing else (an action, a send) rests on it.
   */
  codex_hold?: CodexHold;
  /**
   * Where the first turn sits in the transcript: pass it as `before` for the page
   * of turns before these (with `since`, never reaching back past that cursor), or
   * as `from` to keep polling from it. A `from` answer starts later than `from` when
   * the newest page has moved past it: the turns in between come from `before` +
   * `since`. null at the conversation's beginning; absent for scrollback and from
   * bridges without pages. A cursor the transcript no longer knows answers 409
   * `history_changed`.
   */
  cursor?: string | null;
  /**
   * Turns the transcript holds on paths a `/tree` walked away from, which no page of this
   * conversation can reach. pi moves its leaf pointer without writing an entry, so those turns
   * would otherwise leave the chat with no sign they were ever there. `summary` is pi's own account
   * of the abandoned path, kept when the user answered `/tree`'s "Summarize branch?" with one.
   * `branches` is how many separate paths were left behind — the places a live entry was given a
   * child that is not live — because the count alone reads the same for one abandoned path of four
   * turns and two of two, and the reader pluralizes on it. A session no `/tree` touched answers
   * zeroes — drawn as nothing — since zero and "unknown" are different answers. Absent for every
   * agent that keeps no entry tree.
   */
  abandoned?: { count: number; branches: number; summary: string | null };
  /**
   * The size in bytes of the transcript file the newest page was read from (Codex: its rollout), as
   * the read saw it; absent from an older page and from stores that are not one file (OpenCode,
   * Devin, Hermes, dsh), where the chat says the size is unknown.
   */
  transcript_bytes?: number;
}
