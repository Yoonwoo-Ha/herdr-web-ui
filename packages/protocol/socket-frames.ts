import type { ACCOUNT_OPENS_ALL_CAPABILITY, BlockReceipt, DeviceNotice, NoticeAnswer, NoticeReplay, NoticeSeen } from "./account-devices-api.ts";
import type { HopMarks } from "./hop-marks.ts";
import type { WriteStamp } from "./input-ledger.ts";
import type { LeaseClientFrame, LeaseServerFrame } from "./typing-lease.ts";
import type { MachineAction, MachineEvent } from "./machines.ts";
import type { CoreStatusTime, PaneContext, PlanSummary, SessionSnapshot } from "./protocol.ts";
import type { TaskReceipt } from "./session-turn.ts";
import type { AsksFrame } from "./ask.ts";
import type { DelegationsFrame } from "./delegation.ts";
import type { AgentStatus } from "./runtime-api.ts";

/** WebSocket at /ws
 *
 *  Client -> server frames: attach {pane_id, cols, rows} | detach {pane_id} | input {pane_id, text}
 *    | keys {pane_id, keys} | resize {pane_id, cols, rows} | release-size {pane_id} | role {mode}
 *    | pty-ack {pane_id, stream_id, offset} | secret {id, pane_id, prompt, secret}
 *    | watch {pane_id, cols, rows} | unwatch {pane_id} | conversation-watch {pane_id, enabled, detached?}
 *    | prompt-watch {pane_id, enabled} | insert {id, pane_id, text}
 *  Server -> client frames: snapshot | pty-data | pty-exit | pane-geometry | role-ack
 *    | pane-status | pane-exited | terminals-lost | session-changed | conversation-changed | conversation-delta | prompt-changed | secret-result
 *    | insert-result | input-result | watch-data | watch-end | error
 *
 *  attach {flow_control:"ack"} opts into per-subscription output credit.
 *  pty-data.flow carries a stream_id and cumulative UTF-8 payload offset;
 *  pty-ack is sent AFTER xterm's write callback, never on receipt or reconnect.
 *  attach {flow_control:"ack", compress:"zstd"} lets that stream's pty-data come as `zstd`
 *  (base64, empty `data`); the offset still counts the UTF-8 payload (packages/protocol/terminal-zstd.ts).
 *  Slow consumers close with code 4008; the UI requires an explicit pane reopen.
 *
 *  Roles: a connection starts as `interact`. `role {mode:"observe"}` demotes it server-side:
 *  input/keys/resize then answer a `read_only` error frame and attaching never resizes the
 *  shared pty - the observer instead receives `pane-geometry` and adopts the pty's grid, so
 *  a phone watching a pane can never change the size the operator's PC sees. The client
 *  re-sends its role before the attach replay on reconnect.
 *  On a supported Windows mirror, `attach {windows_fit:true}` opts into native fitting.
 *  Only an interact attach without keep_size may claim control. A held slot is never taken
 *  without `take-over`. `pane-geometry {windows_fit:true, fixed:false}` confirms a controller
 *  stream frame; every other viewer adopts the fixed grid. Resize alone never takes a slot.
 *  After release-size, a fresh attach is required to drive again. No HTTP resize RPC is used.
 *  secret requires the "secret-input" feature, an interact attachment, a matching fresh
 *  prompt and an idle input queue. Its result contains only ok/code, never the value.
 *  watch requires the "watch" feature: a read-only view of the pane drawn for the client's grid
 *  (`herdr terminal session observe`), which, unlike an attach, leaves the pane at the size herdr's
 *  own window gives it. It is not an attach: no input, resize, ACK or input-ready. A tab out of use
 *  detaches and watches; it attaches again when the user is back. One watch per pane and connection;
 *  a second watch for the same pane starts it again at the new grid. watch-end: the view ended
 *  (unwatch does not answer one), and a pane the view could not start for gets one at once. At most
 *  64 panes watched per connection: one more gets its watch-end at once, with no error. A view asked
 *  for as another is given up starts once that one's process has ended. A `pane_id` that is no
 *  string, is blank, begins with a hyphen (blanks before it aside), holds a control character or is
 *  longer than 256 characters answers `invalid_watch`.
 */

/** A connection's authority over the shared ptys: `interact` types and resizes, `observe` only watches. */
export type ClientRole = "interact" | "observe";

/** A pending message's outcome. `resumed`: replayed after a reconnect, only to the device and browser
 * (`receipt_resume_id`) that sent it, for its exact id; it settles a saved copy and never sends input. */
export interface PendingRemoval {
  id: string; outcome: "sent" | "discarded" | "consumed" | "dismissed"; resumed?: true;
}

/** The bridge keeps a follow-up's id across reconnects. A recovered row has request_id 0
 * because its original submit belonged to another connection. */
export interface PendingMessage {
  id: string;
  request_id: number;
  text: string;
  state: "queued" | "sending" | "held" | "uncertain";
  created_at: string;
  /** The PC's clock as this try went out (`sending`), before anything was typed: its turn is written after
   * it. Kept while uncertain; gone once it is queued or held again, and from older bridges. */
  sending_at?: string;
  error?: { code: string; message: string };
  /** What it waits for besides its turn: `omp_starting`, an omp that does not take input yet (a queued row at a
   * pane at rest, or one on its way). Gone once that is over. */
  waiting?: "omp_starting";
  /** its submit was `agent_only`: a resend of a saved copy says so again */
  agent_only?: true | undefined;
  /** A saved held copy carries its original selection across browser reconnects. */
  pending_target?: string | undefined;
}

export type ClientMessage =
  /**
   * Subscribe to this connection server's authorized machine document; requires machine-events. `notify` (feature
   * "machine-events-notify"): each roster comes as its revision (machines-changed) for the client to read with GET
   * /api/machines, never whole; the other documents still come whole. An older server ignores it and sends the roster.
   * `actions`: the PC actions this client words (MACHINE_ACTIONS, as a roster read's `actions=`); an older server ignores it.
   * `browser_panels`: this client reads the browser panels again when told (`browser-panels` events, as the event
   * stream's `browser_panels=1`); a client that does not say so is never sent one.
   */
  | { type: "machine-events"; enabled: boolean; compact_agents?: boolean; notify?: boolean; actions?: readonly MachineAction[]; browser_panels?: boolean }
  /** the typing lease (feature `typing-lease`, typing-lease.ts) */
  | LeaseClientFrame
  /** keep_size: the grid is covered (the chat lens), so the attach leaves the shared pty's size as it is */
  | { type: "attach"; pane_id: string; cols: number; rows: number; flow_control?: "ack"; /** Output of this stream may come zstd-compressed (packages/protocol/terminal-zstd.ts); an older server ignores it. */ compress?: "zstd"; keep_size?: boolean; /** Understands an explicit fixed:false geometry grant on a Windows mirror. Never grants authority by itself. */ windows_fit?: boolean; /** Matches pending rows and receipts to a returning browser on the same device. Grants no permission to type. */ receipt_resume_id?: string | undefined }
  | { type: "detach"; pane_id: string }
  /** Native invalidations require "conversation-watch" and an attachment; observers may subscribe.
   * Detaching clears interest, so reconnect/reattach must enable it again. REST remains authoritative.
   * `detached: true` (feature "conversation-watch-detached"): an interest that needs no attachment, for a client that
   * shows the chat and no terminal. It survives attaching and detaching the pane and ends with a `detached: true`
   * disable or the connection; at most 32 per connection (`too_many_conversation_watches`). */
  | { type: "conversation-watch"; pane_id: string; enabled: boolean; detached?: boolean; visible_cards?: true }
  /** feature "prompt-watch": a `prompt-changed` whenever the prompt on the pane's screen opens, closes or becomes
   * another one, without attaching the pane. Ends with a disable, the connection, or an error `prompt_watch_ended`
   * (the pane closed, or its screen could not be read 10 times in a row); at most 32 per connection
   * (`too_many_prompt_watches`). GET /api/pane/prompt stays authoritative. */
  | { type: "prompt-watch"; pane_id: string; enabled: boolean }
  /** a pane another web bridge holds (`attach_held`): take herdr's attach slot from it, here, now */
  | { type: "take-over"; pane_id: string }
  /** `stop`: the composer's Stop (text a lone ESC). The bridge sends it in the pane's turn, after typing
   * still on its way, and a message sent next waits for it; an older bridge types it like any key.
   * `automatic`: the browser's terminal made the text itself (an answer to the program's query), nobody
   * typed it. On herdr-core it reaches the program as hc's automatic input where hc confirmed it, so it
   * does not make this viewer the active one; everywhere else, and on an older bridge, it is typed as before.
   * `id` (feature "input-receipt"): a per-connection integer the bridge answers with an input-result once the
   * text was written or refused. Without it no input-result comes, as on an older bridge. */
  | { type: "input"; pane_id: string; text: string; stop?: true; automatic?: true; id?: number }
  /** `id` (feature "keys-receipt"): numbered with `input`'s ids, and answered with an input-result the same way once
   * herdr or the attach took the keys, or they were refused. Without it no input-result comes, as on an older bridge. */
  | { type: "keys"; pane_id: string; keys: string[]; id?: number }
  /** a composer message, sent to servers whose snapshot lists "submit": the server types it and
   * its own Enter after a short gap, and answers with a submit-result of the same id. `text` is
   * the message as written (agent.prompt pastes it itself), `payload` the same shaped for the
   * pane's bracketed-paste mode, typed where the runtime cannot prompt the agent. With only a plain
   * shell in front nothing is typed (agent_not_ready), with or without `agent_only`. `typed`: the
   * terminal's own input line, which types `payload` like the keyboard would, into a shell and even
   * into an agent's open menu.
   * An immediate submit (no `delivery`, or `immediate`) is canonical or refused with invalid_submit_text before
   * anything is typed or a draft cleared: `text` holds no terminal control character but tab and newline (so no
   * paste marker), at most 20000 characters (32768 with `typed`) once trailing newlines are dropped and CRLF or a
   * lone CR read as LF, and `payload` is that text with each LF a CR, bare or inside exactly one ESC[200~ ESC[201~
   * pair. A queued or held message types `text` only, and `payload` is not read.
   * `delivery:queue` requires "pending-input" and a live interact attachment at submission.
   * The bridge keeps the message until the agent's next turn or an explicit Send now.
   * After disconnect, the host can deliver an accepted automatic message if it can still
   * verify the sender's access and the original agent. Explicit detach or observe holds it.
   * `delivery:hold` (feature "pending-hold") is the same, except the message is kept as held, also
   * when it arrives after the turn ended: it never goes on its own, only when the owner steers it.
   * Omission keeps the legacy immediate submission.
   * An immediate chat submit is accepted as a queued row (`pending` in its result) instead of typed while the
   * pane's queue waits for its omp to take input: it goes behind what waits there. Once the terminal was typed
   * into during that start, it (and a queue request) is accepted as a held row instead, as what waited there is.
   * Queue request ids increase monotonically per connection; recent duplicates replay their
   * receipt, and retired ids are rejected rather than executed after history eviction.
   * `clear_draft`: an immediate chat message only, sent again over the `draft` its input_draft
   * refusal named: the server clears Claude's input box first while it still holds exactly that,
   * and refuses again (input_draft) when it holds anything else or does not read empty after.
   * `send_anyway`: an immediate chat message only, sent again after an input_draft refusal that
   * named no draft and showed the box (`box`): the server sends once over that box, only into the same
   * Claude terminal and session that refusal was for (else pending_target_changed), and only while the
   * box still shows that `box` or reads empty (else input_draft again, with the new box). Not with
   * `clear_draft`.
   * `resend_id`: stable held-copy ID for immediate chat resends across connections; the bridge
   * shares the first outcome for 60 seconds after settlement. `resend_generation` defaults to 0;
   * only a definitive no-input refusal permits the next attempt generation. A retained withdrawal
   * overrides every generation with `pending_discarded`; the client drops that exact saved copy.
   * Older clients treat this unknown refusal as uncertain and retain non-resendable text.
   * A retained ambiguous resend or dismissed uncertain row refuses new attempts with
   * `pending_uncertain`, including other generations of the same stable ID.
   * Not with `send_anyway`:
   * that combination returns invalid_delivery before reserving or replaying an ID. No `clear_draft`.
   * Older peers ignore it.
   * `agent_only` (feature "agent-only"): the message is for an agent alone (a chat message carrying comments on
   * a reply, #511, whose `> quote` lines a shell would read as redirects). The server refuses it with
   * agent_not_ready, typing nothing, when no agent is in front of the pane as it would type it; a queued or held
   * one keeps the rule until it is typed. Not with `typed`; anything but true is invalid_delivery.
   * `expected_target` (feature "session-target"): the selected live session, checked again after the
   * pane's input lane and typing lease admit an immediate agent-only send. A draft retry with the
   * same command_key must carry the same target.
   * `pending_target` (feature "pending-target") binds a queued or held message and its saved resend to the
   * conversation selected when the user pressed Send. The queue checks it before acceptance and delivery.
   * Only OpenCode accepts a target without `agent_only`, so an ordinary message can use skill autocomplete.
   * `queue_agent` requests native delivery of an agent-only follow-up. The host verifies the named
   * foreground agent and chooses its queue keys. Claude, OpenCode and session-bound Codex require `pending_target`.
   * Older hosts ignore the hint and keep the message in the ordinary Ovis queue.
   * `command_key`: UUID of a draft send, kept across manual retries until edited or acknowledged.
   * The WebSocket upgrade's optional `receipt_resume_id` identifies the browser even before attach.
   * A recent acceptance for this pane, device and browser answers `replayed`, as does one whose message still waits in
   * the queue or whose turn still runs (task-receipts); an uncertain result repeats its refusal. Neither writes again.
   * A replayed pending item is a copy, not a lease.
   * `withheld` (feature "withheld-enter"): the same message again, after a submit_partial whose message is
   * FALLBACK_ENTER_WITHHELD_MESSAGE for a Claude Code pane: `send` presses Enter, `take_back` clears the box, each only
   * while the Claude the text was pasted into still shows exactly that paste in its box (else input_changed, nothing
   * pressed). Immediate only, with nothing else that changes delivery. Older servers ignore it and send the message again. */
  | { type: "submit"; id: number; pane_id: string; text: string; payload: string; typed?: boolean; delivery?: "immediate" | "queue" | "hold"; queue_agent?: string; clear_draft?: string; send_anyway?: true; resend_id?: string; resend_generation?: number; agent_only?: true; command_key?: string; expected_target?: string; pending_target?: string; withheld?: "send" | "take_back" }
  /** `withdrawal_only`: Edit's discard may withdraw only queued/held input; uncertain text stays
   * with its owner and returns pending_uncertain, rather than being dismissed. Older servers ignore
   * this optional field and retain their existing discard behaviour, without this protection.
   * `launch_ended`: the client tells first_message_launch_ended apart; an older one, which would take that
   * unknown code as maybe typed, is answered pending_target_changed for it */
  | { type: "pending-action"; id: number; pane_id: string; pending_id: string; action: "steer" | "discard"; resend_generation?: number; launch_ended?: true; withdrawal_only?: true }
  /** What became of the send whose `command_key` is `request_id` (feature "task-receipts"): answered with a
   * task-receipt, and with each later one of that send while this connection lasts. It never sends input. Asked after
   * a reconnect in place of sending the message again. */
  | { type: "task-lookup"; pane_id: string; request_id: string }
  /** the terminal's input line typed into the pane without Enter (feature "terminal-insert"), answered
   * with an insert-result of the same id once herdr has the bytes. `text` is one line of the draft,
   * as written: a line break is refused (`unsafe_multiline`), since nothing reports whether the pane's
   * program takes several lines as one bracketed paste (herdr's attach always opens with its own
   * ESC[?2004h) and a shell would run each, and an escape (a paste marker included) is refused with
   * every control byte. The bridge never adds a terminator, a key, a focus, a resize or a take-over
   * for it. Requires a live interact attachment
   * the sender is in, and refuses observe, a held or unready pane and a password prompt on screen.
   * At most 32,768 UTF-16 code units and 128 KiB of UTF-8 (packages/protocol/terminal-insert.ts). Never queued
   * or replayed: a connection that drops settles it as not confirmed, and the draft stays. */
  | { type: "insert"; id: number; pane_id: string; text: string }
  /** Masked input: revalidate the visible prompt, type literal bytes + Enter immediately.
   * Never queued, retried, sent through agent.prompt, or echoed in a result. */
  | { type: "secret"; id: number; pane_id: string; prompt: string; secret: string }
  | { type: "resize"; pane_id: string; cols: number; rows: number }
  /** this client's terminal is covered again (the chat lens): if the pty has its grid, the server sizes
   * the pty for the latest grid of another interact client still showing the terminal, or leaves it.
   * Never answered; an older server ignores it, so it needs no feature. */
  | { type: "release-size"; pane_id: string }
  /** Cumulative UTF-8 payload bytes processed by xterm, only for this subscription. */
  | { type: "pty-ack"; pane_id: string; stream_id: string; offset: number }
  | { type: "role"; mode: ClientRole }
  /** whether this page is in use: visible and focused. While any connection of a server says
   * so, that server sends no web push to any device (#751). Sent on connect and on every change,
   * also through a remote PC's socket (the connection server reads it there too); an older
   * server ignores it, so it needs no feature. */
  | { type: "presence"; active: boolean }
  /** a read-only view of the pane at this grid, for a tab out of use (feature "watch"); never resizes the pane */
  | { type: "watch"; pane_id: string; cols: number; rows: number }
  | { type: "unwatch"; pane_id: string }
  /** liveness only (feature "ping"): answered at once with a `pong` of the same id, for any role. The
   * client sends it when the page comes back, the network changes or nothing arrived for a while,
   * and drops a socket that stays silent: a half-open one still reads OPEN in the browser. A remote
   * PC's socket relays it unchanged, so the remote server's snapshot decides whether it is sent. */
  | { type: "ping"; id: number }
  /** device table T57 (feature "account-opens-all/1"): this row has seen the notices up to `seq`; it decides nothing */
  | NoticeSeen
  /** device table T51, T53 (feature "account-opens-all/1"): "It's me", or "Not me" with its signed blocks, for one notice */
  | NoticeAnswer;

/** Local-only diagnostic metadata. This contract never contains a message, URL or credential. */
export type ClientConnectionEventKind = "connect" | "open" | "connect_timeout" | "close" | "socket_error"
  | "pagehide" | "pageshow" | "hidden" | "visible" | "online" | "probe" | "probe_retry"
  | "probe_overdue" | "probe_drop" | "pong" | "submit_sent" | "submit_result" | "submit_timeout"
  | "submit_disconnect" | "input_held" | "probe_input_blocked" | "closing_wait"
  | "resume_held" | "resume_released";
export interface ClientConnectionEvent {
  seq: number;
  at: number;
  connection: number;
  kind: ClientConnectionEventKind;
  socket_state: number | null;
  visibility: "visible" | "hidden" | "unknown";
  online: boolean | null;
  code?: number;
  elapsed_ms?: number;
  pending?: number;
  request_id?: number;
  attempt?: number;
  result?: "ok" | "refused";
}
export interface ClientConnectionTrace {
  client_id: string;
  target: "local" | "remote";
  events: ClientConnectionEvent[];
}

/**
 * What a server supports beyond the base protocol, listed in its `features` frame and its first snapshot; older bridges list nothing.
 * `terminal-history` (herdr-core, which has no viewport to scroll): each attach clears the client's scrollback and replays
 * the pane's last TERMINAL_REPLAY_LINES lines (all hc keeps, as a rule), so the client keeps the scrollback and scrolls it itself. Without it herdr
 * owns the scrollback and the client keeps none.
 * `terminal-modes` (herdr-core, whose attach stream carries the program's modes, application cursor keys included): the
 * client's own terminal knows how the program reads a plain arrow, so the browser types it as xterm encodes it (`input`),
 * in order with the keys typed around it. Without it the attach never says (herdr), and a plain arrow is a named key
 * (`keys`) herdr encodes for the program.
 * `keys-receipt`: a `keys` frame's `id` is answered with an input-result, as an `input`'s is. A bridge with only
 * `input-receipt` ignores that id, so the browser confirms its keys with a ping, as before.
 * `conversation-search`: GET /api/pane/conversation/search answers; without it the browser offers no conversation search.
 * `conversation-watch-detached` and `prompt-watch`: a client may follow a pane's conversation and prompt without
 * attaching it (the `conversation-watch` and `prompt-watch` frames).
 * `secret-prompts-2`: a `secret` is taken at the prompts #3566 added (git over HTTPS, ssh-add, ssh-keygen, an IPv6
 * host's password). `secret-prompts-3`: at every prompt packages/protocol/secret-prompt.ts reads now (an interactive ssh
 * sign-in, sudo in any language, passwd, mysql, gpg, openssl too). A bridge answers `invalid_secret` at a prompt
 * outside what it lists, so the browser types that secret as direct input instead (`input`, never kept), while
 * its own screen still shows the prompt.
 * `account-opens-all/1` (ACCOUNT_OPENS_ALL_CAPABILITY): listed only while OVIS_ACCOUNT_OPENS_ALL is on at the PC (device
 * table P10, P15, T57). Only then may the server send `device-notice` and `device-notice-replay`, and only then does a
 * client send `notice-seen` and `notice-answer`.
 * `input-ledger`: each `pty-data` frame read from the pane carries `writes` (input-ledger.ts WriteStamp): `foreign` is
 * always true, alone when a write by someone other than this connection was recorded since its previous frame, with
 * `unknown: true` when the PC can't tell. Through another PC it holds only when each forwarding PC marked its hop in
 * `input_ledger_hops` (hop-marks.ts `reaches`).
 * `typing-lease`: the PC grants a pane's typing lease and holds every other Ovis writer at its write gate while it is
 * held (typing-lease.ts). Through another PC it holds only when each forwarding PC marked its hop in
 * `typing_lease_hops`.
 * `task-receipts`: a `task-lookup` is answered (session-turn.ts). Listed only to a connection whose sends the PC can
 * tell from another browser's: a paired device, or one behind a PC that names its browsers.
 */
export type ServerFeature = typeof ACCOUNT_OPENS_ALL_CAPABILITY | "input-ledger" | "typing-lease" | "submit" | "pending-input" | "pending-hold" | "secret-input" | "input-ready" | "take-over" | "watch" | "conversation-watch" | "ping" | "terminal-insert" | "agent-only" | "session-target" | "codex-text-paths" | "pending-target" | "machine-events" | "machine-events-notify" | "terminal-history" | "terminal-modes" | "input-receipt" | "keys-receipt" | "conversation-search" | "conversation-watch-detached" | "prompt-watch" | "secret-prompts-2" | "secret-prompts-3" | "task-receipts" | "withheld-enter";

/** Where a connection's machine events go on once the PC ends them on its socket (machine-events-ended). */
export type MachineEventsFallback = "sse" | "poll";

/** Full replacement for this exact history and byte count. Discard it on a new revision,
 * empty text, disconnect or unwatch. Frames can be dropped. Expire the preview 3 seconds
 * after the last matching frame even when no withdrawal or conversation change arrives. */
interface ReplyPreview {
  history_id: string;
  transcript_bytes: number;
  text: string;
}

export type ServerMessage =
  | { type: "machine-event"; event: MachineEvent }
  /** the subscription ended because a machine event would overrun this socket's output budget: the page takes them over SSE
   * until its next connection, or, `use: "poll"`, reads GET /api/machines instead, which a PC from before account devices
   * had a paired device's rights names for one the account let in (it refused that device the stream). Older PCs name nothing. */
  | { type: "machine-events-ended"; use?: MachineEventsFallback }
  /** the roster changed (a subscription that asked for `notify`): `revision` counts this subscription's rosters from 1 */
  | { type: "machines-changed"; revision: number }
  /** the first frame of a connection, before the snapshot that can wait seconds on herdr: what this server
   * supports and this socket's `connection` id (the snapshot names the same), and the herdr it reads now
   * (`herdr_lifetime` as a snapshot names it; absent when unproven). A page acts on it before the snapshot only
   * when that herdr is the one it already knows. Older bridges never send it: their features come with the snapshot.
   * `paste_dir`: the absolute folder `OVIS_PASTE_DIR` sends this PC's uploads to, so the page reads an upload's
   * path whole through it (apps/web/src/lib/pasteFolders.ts, #2771); absent when uploads go to each pane's `<cwd>/.ovis` */
  | { type: "features"; features: ServerFeature[]; connection: string; herdr_lifetime?: string; paste_dir?: string; /** this PC's clock (ms) as it sent the frame: a page reckons the PC's times on its own clock from it */ server_time?: number; } & HopMarks
  /** `connection`: this socket's id on the PC, for a create request's `first_message_connection`; older bridges send none */
  | ({ type: "snapshot"; snapshot: SessionSnapshot; features?: ServerFeature[]; connection?: string } & HopMarks)
  | LeaseServerFrame
  /** raw PTY bytes: append to the terminal, never repaint over it. A mirrored pane (HerdrIdentity.terminal_mirror) sends whole screens the same way. */
  /**
   * `replay`: these bytes are the screen from before this client attached (the first frame of a new
   * attach), drawn but never asked again for side effects such as a clipboard write. Live output and
   * older bridges omit it.
   */
  | { type: "pty-data"; pane_id: string; data: string; /** Only to an attach that offered `compress`: this frame's output as the stream's next zstd bytes, base64, with `data` empty. */ zstd?: string; flow?: { stream_id: string; offset: number }; replay?: true; /** a piece of an attach's paint (its first screen, the history it draws): no live output of the pane */ paint?: true; /** `input-ledger`: the writes into the pane this output may reflect */ writes?: WriteStamp }
  | { type: "pty-exit"; pane_id: string; code: number | null }
  /** a pane that waited for another web bridge to let go of its terminal (error `attach_held`) is attached again */
  | { type: "attach-resumed"; pane_id: string }
  /** Attachment readiness (omitted ready means true); false revokes it during retry. Never a typed-text acknowledgement. */
  | { type: "input-ready"; pane_id: string; ready?: boolean }
  /** sent to a client joining an attachment whose stream ended after it was ready, before the replay: the replay is the screen from before, so only output after the next `input-ready` shows the pane as it is. Presentation only; input readiness is unchanged */
  | { type: "output-recovering"; pane_id: string }
  /** the shared pty's grid changed: observe clients adopt it, interact clients drive it. `fixed`: the grid is the pane's own in herdr (a mirrored pane), so every client adopts it and none resizes */
  | { type: "pane-geometry"; pane_id: string; cols: number; rows: number; fixed?: boolean; /** A fit-aware viewer can ask for control with a fresh interact attach after it released size. */ windows_fit?: true }
  | { type: "role-ack"; mode: ClientRole }
  /** ok after Enter delivery, or bridge acceptance (`pending`); never an agent execution acknowledgement.
   * `draft`: on an immediate send's input_draft, the one-row draft in Claude's input box that a send
   * with `clear_draft` may clear (absent when the box is not one the server clears).
   * `box`: on an immediate send's input_draft that names no draft, what the server read in Claude's
   * input box (plain rows, cut at 200 characters; empty when no whole box could be read). Present
   * only when a send with `send_anyway` may follow; an older server never sends it.
   * `submit_partial`: the explicitly confirmed terminal draft was cleared, but the send's
   * deadline then expired before the message was sent; never a nothing-typed receipt.
   * `typed_now`: on a queued send, this request typed the message at once (the turn had ended
   * before it arrived); on a held copy's resend (`resend_id`), this request typed it. A replayed id, a
   * row sent or discarded since, or a copy another connection sent answers ok without it; an older
   * server never sends it.
   * `sending_at`: on an ok for a message this request typed (an immediate send, or one with
   * `typed_now`), the PC's clock (ISO 8601) before it typed anything, as a queued row's `sending_at`:
   * the message's turn is written after it on that clock. An older server never sends it. */
  | { type: "submit-result"; id: number; pane_id: string; ok: boolean; pending?: PendingMessage; replayed?: true; typed_now?: true; sending_at?: string; code?: string; message?: string | undefined; draft?: string; box?: string }
  | { type: "pending-result"; id: number; pane_id: string; pending_id: string; ok: boolean; code?: string; message?: string }
  /** the answer to a task-lookup, and each later state of that send (session-turn.ts) */
  | TaskReceipt
  /** ok once herdr accepted the inserted bytes (`pane.send_text` answered), never that the program
   * took or ran them; a refusal names why and nothing was typed, except `insert_failed`, whose bytes
   * may or may not have arrived. Older bridges never send it. */
  | { type: "insert-result"; id: number; pane_id: string; ok: boolean; code?: string; message?: string | undefined }
  /** the answer to an `input` with an `id` (feature "input-receipt") or `keys` with one (feature "keys-receipt"): ok
   * once its bytes were written to the pty or herdr took them, never that the program read them; a refusal names why
   * (an error frame says it to the user too). Answers are matched by id, not ordered.
   * Input whose connection ended before its turn is never typed, and nothing answers it. */
  | { type: "input-result"; id: number; pane_id: string; ok: boolean; code?: string }
  /** Owner-only receipt and state; only an explicit removed outcome permits deleting a retained client message.
   * `dismissed` removes an uncertain copy, never proves withdrawal or delivery. Existing clients
   * remove owned IDs for any explicit outcome; Edit restores only `discarded`. */
  | { type: "pending-messages"; pane_id: string; messages: PendingMessage[]; removed?: PendingRemoval[]; /** exact IDs a closed connection's
   * follow-ups the bridge holds untyped, replayed like a `resumed` receipt: a saved copy is held again for an explicit send.
   * Its own field, as clients that predate it remove a copy for any `resumed` removal. */ held?: string[];
  /** by held ID, how many ms the bridge still keeps that receipt: past it, the proof is gone and the copy is uncertain again */ held_ms?: Record<string, number>;
  /** by held ID, when (this PC's clock, ms) the bridge's receipt ends: a page never holds the copy past it */ held_until?: Record<string, number>;
  /** this PC's clock (ms) as it sent a frame with held IDs: their ends are reckoned on the page's clock from it */ server_time?: number }
  | { type: "secret-result"; id: number; pane_id: string; ok: boolean; code?: string }
  /** agent-status push for ANY pane, attached or not (server-side status collector) */
  | { type: "pane-status"; pane_id: string; agent_status: AgentStatus; finish_id?: number | undefined; finish_epoch?: string | undefined; /** a pane's running background tasks (OmO's, or a Claude Code pane's subagents and commands), when the frame is about them: it changes no status */ background_tasks?: number; /** every frame says it: absent, the pane does not wait on its turn's background work */ background_wait?: true; /** every frame says it: absent, the pane does not rest on a failed turn (HerdrPane.turn_failed) */ turn_failed?: true; /** a pane's plan, when the frame is about it (null: it keeps none now); it changes no status */ plan?: PlanSummary | null; /** a pane's context, when the frame is about it (null: none reported now); it changes no status */ context?: PaneContext | null; /** the hub's time of this status change (HerdrPane.changed_at), when the frame changes the status */ changed_at?: number }
    & { core_status_time?: CoreStatusTime }
  /** Native transcript invalidation for an interested attached pane; signature is opaque, not a REST ETag. Refetch the existing conversation endpoint. */
  | { type: "conversation-changed"; pane_id: string; signature: string }
  /** Ephemeral live text/thinking chunk pushed for a watched pane while an assistant turn streams
   * (ACP chunks, Codex app-server deltas, OpenCode SSE deltas). Superseded by GET /api/pane/conversation;
   * `reset: true` clears the preview (`final: true` holds it until the authoritative transcript read lands). */
  | { type: "conversation-delta"; pane_id: string; kind?: "text" | "thinking"; delta?: string; item_id?: string; reset?: true; final?: true; resync?: true;
      claude_preview?: ReplyPreview; codex_preview?: ReplyPreview }
  /** the prompt on a watched pane's screen (`prompt-watch`) opened, closed or became another one: read GET /api/pane/prompt
   * again. The first comes with the watch's first read. `signature` is opaque, the same for the same prompt text */
  | { type: "prompt-changed"; pane_id: string; signature: string }
  /** a pane's process exited (pushed even when nobody is attached to it) */
  | { type: "pane-exited"; pane_id: string }
  /**
   * herdr-core's holder died and took every terminal's program with it (most often the OS ran out of memory and
   * killed it): one notice for the PC instead of a `pane-exited` per pane. Kept terminals come back as shells in
   * place. Older bridges never send it; older clients ignore it.
   */
  | { type: "terminals-lost" }
  /** session structure changed (pane created/closed): refetch /api/session */
  | { type: "session-changed" }
  /** every delegated task the PC keeps, whole, after each change (delegation.ts); never sent while there is none */
  | DelegationsFrame
  /** every question a project's Collie asked its person, whole, after each change (ask.ts); never sent while there is none */
  | AsksFrame
  /**
   * The browser panels this PC's own Ovis keeps changed (browser-panel.ts): a window that shows them through another
   * Ovis, one this PC is paired with, reads them again there. It says nothing of what changed. Older PCs never send it;
   * older clients ignore it.
   */
  | { type: "browser-panels" }
  /**
   * herdr moved pane `from` to another workspace under the new ID `to`, wherever the move was made. Sent
   * before the `session-changed` of that move. The server's own state follows it: pending messages are
   * under `to` (held for an explicit send), and a terminal attached as `from` ended (`pty-exit`): attach
   * `to` instead. Older bridges never send it; older clients ignore it.
   */
  | { type: "pane-moved"; from: string; to: string }
  /** herdr's own focus moved to this pane (its `pane.focused`, also sent for a tab or workspace brought
   * to the front), whoever moved it: its TUI, its CLI or a script. A browser follows it only when
   * asked to (Settings → Terminal); an older bridge never sends it */
  | { type: "pane-focused"; pane_id: string }
  /** a watched pane's screen as herdr draws it for the watch's grid: whole screens and changes, written as they come; never acknowledged */
  | { type: "watch-data"; pane_id: string; data: string }
  /** the watch ended (pane gone, herdr closed it, or this herdr has no read-only view); the client keeps its last screen */
  | { type: "watch-end"; pane_id: string }
  /** the answer to a `ping`, with its id; only this frame, for a ping in flight, ends the client's liveness probe */
  | { type: "pong"; id: number }
  /** device table P15, T57 (feature "account-opens-all/1"): one new journal entry, sent only by the server and only with the flag on */
  | { type: "device-notice"; notice: DeviceNotice }
  /** device table T57 (feature "account-opens-all/1"): the unseen notices. Sent right after the `features` frame and before
   * any other frame (the snapshot included), never first, so the client already knows account-opens-all/1 when it arrives */
  | { type: "device-notice-replay"; replay: NoticeReplay }
  /**
   * account-opens-all/1: the answer to a `notice-answer` "Not me", one receipt per block it carried, in its order
   * (device table T51, T60). Only `applied` and `already_applied` are done
   */
  | { type: "notice-answer-result"; id: string; receipts: readonly BlockReceipt[] }
  /** `pane_id` names an affected pane; `operation` identifies the opening snapshot even when its fault code varies. */
  | { type: "error"; code: string; message: string; pane_id?: string | undefined; operation?: "session.snapshot" };
