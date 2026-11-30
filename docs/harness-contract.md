# Harness contract (draft, H0)

The contract for Ovis's harness layer: what it says about machines, harnesses and sessions, the
harness tool Ovis hands to agents it starts, and the safety rules around both. The owner decided
D18, D19, D21 and D23 on 2026-11-24 and updated the D19 default on 2026-11-25
([decisions](#decisions)). For the local ACP implementation, see
[Ask another coding agent](harness-tool.md) and `shared/harness-contract.schema.json`. The terminal
fallback (FAP's terminal wire) and starts on other machines (G3) are built; Windows transport is not.

The protocol a caller sees is FAP as Sisyphus Labs specifies it (owner, 2026-11-30): see
[FAP in Ovis](fap.md) for the link to the spec, Ovis's extensions and where it differs. This page is
the design record behind it and the safety rules Ovis keeps on top.

- Source: the direction plan `ovis-direction-1123` (`PLAN.ko.md`, revision 2), chapters 11 and 12
  and step H0 of 4.7. ACP background is in its chapters 10 and 13.
- Code cited at `origin/main` 1d71a718d (2026-11-24).
- Marks: **(read)** seen in the code or docs at that commit, **(plan)** taken from the plan,
  **(proposal)** this draft's own suggestion, **(unverified)** nobody has checked it.
- Revised on the owner's direction (2026-11-23 and 2026-11-24, relayed by Dori): Ovis drives the
  harness an agent asks for as the ACP client, and every approval goes to a person. See
  [the goal](#decisions) and [where ACP stands](#what-ovis-is-in-this-contract).
- M15, the measurement H0's exit asks for (does the Ovis path report turn end, the turn's last answer
  and a pending approval better than `hc wait` and `hc read`?), ran on 2026-11-29 for FAP stage 1
  against the owner's pass bar (FAP open decision 13): over at least 200 turns per agent, no turn
  reported ended while still running for `strong`, `weak` never early, and the answer equal to the
  agent's own record in every tied turn. Each turn went through `fap/1` from an hc pane, in an
  isolated HOME on a private hc 0.1.18, with a cheap model (claude-haiku-4-5) and a mix of one-word,
  file-reading and two-sentence tasks. Truth was read raw, not through Ovis's readers: Claude Code's
  transcript JSONL with times, and OpenCode's own message store with each turn's completion time; a
  turn counts as early when the agent wrote after the report, or hc said `working` at the report or
  1.5 s after it.

  | Agent, wire | Turns | `strong` | `weak` | Early (`strong` / `weak`) | Answer equal | Ended from |
  |---|---|---|---|---|---|---|
  | Claude Code 2.1.330, terminal | 210 | 210 | 0 | 0 / 0 | 210 of 210 | `hook` (with hc at rest) |
  | OpenCode 2.2.2, ACP | 208 | 208 | 0 | 0 / 0 | 208 of 208 | `acp` |

  Two more OpenCode turns fell in an Ovis server restart and answered `unavailable` instead of a
  result. Verdict: pass. Not covered: a turn that waits on an approval, a Stop kept going by another
  Stop hook, a person typing into the child, and other agents. The fallback of the plan (keep only
  view and safety verbs, leave send, wait and result to hc) is not needed.

## fap/1

Ovis's own calls before it followed the FAP spec; each FAP call now rides on them ([FAP in Ovis](fap.md)),
and they still answer under their own names for one release. The wire id is `fap/1` (FAP, design `~/.dori-sa/reports/fap-design/DESIGN.md`; the owner took every
recommendation of its section 7 on 2026-11-29). It is `ovis-harness/0` plus the changes below;
`shared/harness-contract.schema.json` stays the one source, and its `legacy_tools` keep the `/0`
verbs.

- **Five session calls**: `open`, `send`, `read`, `interrupt`, `close`, beside `machines`,
  `harnesses` and `ls`. A request sent as `ovis-harness/0` is still answered, in its own envelope
  and kind tags, by the same code through one verb table (`server/agent-tools/verbs.ts`):

  | `/0` verb | `fap/1` call |
  |---|---|
  | `start` | `open` |
  | `ask` | `open` with `task` and `wait_s` (the `/0` answer keeps kind `ask`) |
  | `send` | `send` with `task` |
  | `answer` | `send` with `answer: {question_id, choice \| choices \| text}` |
  | `wait` | `read` with `what: state` and `wait_s` (30 s when `/0` named none) |
  | `result` | `read` with `what: result` and optional `turn` |
  | `stop` | `close` (the `/0` answer keeps kind `stopped`) |

  The MCP tools are `agent_<call>`; the `/0` tool names stay callable for one release.
- **`interrupt`** stops a running turn and keeps the session (stage 2). ACP: `session/cancel`
  through the keeper, then a 10 s watch; refused while a request waits on a person, since the keeper
  cancels pending requests with the turn. Terminal wire: hc's `terminal.interrupt` (Esc for a TUI
  that reports status) only on a turn that runs; `already_ended` with no key pressed otherwise,
  `waiting_human` on a dialog, `unsupported` without status reports. A cancelled terminal turn
  ends `cancelled`, `end_from: terminal`, `weak`.
- **Events** (stage 2): `{"verb":"events","args":{"session"?,"after"?:{"epoch","seq"}}}` on the hub's
  socket keeps the connection open: `missed` first (or the events after `after`, while the last 4096
  of this epoch are kept), then `event` lines (`session_opened`, `state`, `turn_started`,
  `turn_ended`, `session_closed`) for the caller's own children, rechecked before every line, and a
  `heartbeat` every 15 s. Facts only, never text. Not offered over MCP; `ovis agent events` prints it.
- **People win and own** (stage 2): a person's keys in a terminal child through Ovis make it theirs
  (`taken_over` for send, interrupt and close, G9). Terminals a person opens in Ovis are labelled
  `ovis.owner=user` (L1); an agent's send, interrupt or close there answers `not_owner` with the
  reason and writes an audit row with `refusal` (L2). Ownership always comes from the ledger, so the
  label grants nothing. The terminal wire's send and interrupt checks are named guard lists, and a
  test takes each out in turn to show its case then fails (G12).
- **Devices** (stage 4): `POST /api/fap` takes the same envelope without a token,
  `{"contract":"fap/1","verb","args"}`; the request's own access is the authority (this PC's window, a
  paired device, the relay). A device that watches gets `scope`, `machines`, `harnesses`, `ls` and
  `read`; one that drives also `send`, `interrupt` and `close`, on any session, as the person it is:
  no takeover, mode, command-character or time checks (those guard agents), the one-line, dialog,
  running-turn and input-box checks as for anyone; its `interrupt` stops whatever hc says runs, also a
  turn typed in the terminal itself, and presses nothing at rest. Its sends get turn ids, ends and receipts like an
  agent's: the terminal driver keeps the pane's turns in memory, never in the agents' ledger, so the
  pane stays the person's (`owner: user`) and no agent reaches it through them; an agent's child a
  device touches becomes the person's (G9), and the device's turns there are read by their own ids.
  Each audit row names the device that acted. A device opens nothing through FAP (`unsupported`):
  Ovis's own New session does that. On an ACP child its `interrupt` is the chat's hold. Audit rows
  name `principal: device`. Its events come on the WebSocket: `{"type":"fap-events","enabled":true,
  "after"?}` (feature `fap-events`), answered by `{"type":"fap","line"}` frames with the stream's lines,
  every session's facts, as long as the connection is open.
- **The chat through the drivers** (stage 4, design 2.5): a person's Stop on an agent whose file has a
  terminal wire goes as `POST /api/fap` `interrupt`, so the stop key is pressed only while hc says its
  turn runs (it falls back to the old key on a refusal other than `unavailable`, or an older PC); on an ACP child the Stop
  stays its hold, and `/api/pane/turn/cancel` now answers with the hold's `receipt` too. A message
  the chat types at once keeps its own checks and typing, and its `submit-result` carries the FAP
  `turn_id` and `receipt` (`delivery: typed`), so a device can read that turn's end and answer. A line
  that starts no turn (a command) ends `unknown` once the agent rests past the hook's grace.
- **Receipts.** `open`, `send`, an answer and `close` carry `receipt {id, verb, at, session,
  turn_id, key, duplicate, via, delivery}`; `id` is the row the call wrote to `audit.jsonl`, which
  now also records `id`, `principal` (`agent` or `pane`) and `via` (the wire). A repeated key
  changes nothing and carries no receipt.
- **Trust on every result.** `TurnResult` gains `turn_end` (`strong`, `weak`) and `fidelity`
  (`exact`, `derived`, `guess`); `end_from` gains `sdk` and `screen`, `answer_from` gains `sdk`.
  An ACP turn is `strong`/`exact`; a read of another agent's transcript is `weak`/`derived` with
  `turn_id: null`.
- **`unsupported`**, a new refusal code: this wire or agent can never do this here, so open the
  terminal. `unavailable` still means "it may have happened; read before repeating".
- **Where and whose.** `open` takes `wire` (`acp`, `sdk`, `terminal`) and `place` (`{in: parent}`,
  `{in: other}`, or `{workspace, tab?, name?}`). `SessionRef` gains `uid`, `tier` (A, B, C),
  `real_tui` (`attached`, `handoff`, `none`), `owner` (`user`, `agent`, or null when unknown) and
  `place` (`{workspace_id, tab_id}`, or null when Ovis chose none: an ACP child follows its
  parent's tab). `drive` gains `sdk`; `SessionState.on` gains `auth`.
- **A child's model** (stage 6): `model {session, model?, effort?}` reads what the owner's child offers
  (`kind: model`, the composer's `PaneModelState`) or picks one of its ids, through the same controls
  the composer's switch uses; `unsupported` where the agent offers nothing, `unavailable` with the
  agent's own words when it refused. Audited as `model`, no values.
- **Lead agents** (stage 6, design section 11): with **Lead agents** on in Settings (`agentHarnessTool.lead`,
  off by default), a depth-0 run of this PC is a lead. Its terminal-wire `open` may add `mode: "write"`
  (the description's `write_args`: OmO's `full-access` preset, which OmO applies under the person's own saved preset and rules; only in a git checkout that is not the home
  folder or above it), `env` (`TMPDIR` and `DORI_*`, at most 16) and `place: {workspace: "new", name}`;
  its child runs with hc's `outlive_parent`, carries its place as labels, takes new work for 24 hours
  instead of 60 minutes, and at most 32 run on a PC. The open answers `claim`, a secret shown once:
  `claim {session, secret}` by a later lead run moves the child (its run and open key too) to that run
  and answers a new secret (`kind: claimed`; both owners' streams get a `claimed` event). The child may
  `report {text, key?}` (several lines, 20000 characters): kept in `reports/<uid>.jsonl` (64, 256 KiB),
  told to the lead's stream as `{type: report, report_id}` and in `missed`, read with
  `read {what: "reports", cursor?}` (`kind: reports`, untrusted text) until the child is closed. Turned
  off, a lead's child takes no task (`not_granted`), reports nothing and is claimed by no one. Lead
  children are terminal-wire children only: a lead's ACP child is an ordinary one (`session.lead` absent).
- **Several lines** (stage 6): a terminal wire whose description says `input.multiline: "bracketed"`
  (OmO, `fixtures/omo-5.1.86-multiline.json`) takes a task of lines (LF, or CRLF taken as LF) as one paste, at a version inside its recorded window; every
  line is checked for the agent's command characters, and every other control character is refused.

The sections below were written for `ovis-harness/0`; where they name a `/0` verb, read the
`fap/1` call from the table above.

## Decisions

**The goal (owner, 2026-11-23).** With Ovis installed, an agent such as Claude Code or omo uses
other harnesses, Gemini CLI or agy (Antigravity) first, freely over ACP:

- The calling agent calls one tool Ovis gave it (ask another harness, or hand it a task).
- Ovis is the ACP client. It starts that harness, sends the task and returns the answer.
- The harness's conversation shows in Ovis's screens, under the agent that asked.
- Every permission request (`session/request_permission`) goes to a person as Ovis's approval card,
  never to the calling agent. An ask whose harness requests nothing, a read-only question, ends with
  no card.
- The calling agent never becomes the ACP client itself and never receives an approval request.
- Scope: this PC first.

The owner decided the four questions H0 waited on (2026-11-24, in the Dori session):

| # | Question | Decision | Where it lands |
|---|---|---|---|
| D18 | Does Ovis own a common harness-layer interface? | (c), as far as H2: this contract, the read-only commands for people (H1) and the harness tool handed to agents on this PC (H2). Another machine (H3) is not part of it yet. Ovis still never decides or hands out work (D22): it runs the one ask the calling agent made. | [Commands](#commands-and-the-code-they-use), the ACP drive path, [the safety rules](#safety-rules-g1g12) |
| D19 | What may an agent do through the harness tool? | View, start and send on this PC by default, subject to the launch checks. A child starts over ACP with its harness's ordinary mode and the person's settings. The person may narrow the list of harnesses, switch to view only or turn the tool off. Starting on another machine requires a person's approval: each time, unless the owner chose Always allow for that agent and machine (G3). Only a person can answer a child's approval. Machine commands (`exec`, `file`) stay hc's and Ovis does not open them. | The `Scope` values in [the schema](#schema-draft); rules G2, G3 and G8; [child defaults](harness-tool.md#child-defaults-and-approvals) |
| D21 | What shape is the contract? | (a): one schema generates the types, and the commands' `--json` output is the stable surface. It survives a Rust port of the inside unchanged (plan 11.3). | [Schema](#schema-draft) |
| D23 | Default limits of the harness tool | Depth 1, settable up to 3. No limit on running children per parent (owner decision 2026-11-24). 60 minutes per child. 30 calls per minute per run. Cost is shown wherever the harness reports it. No further limit. | `Limits`; rules G4, G5 and G7 |

**D19 clarification (2026-11-25):** An agent may answer its own child's structured question, never
its permission request. `agent_send` with an `answer` (`/0`: `agent_answer`) takes a session and question ID, not a card's permission
option ID. A successful answer or pass is audited without the question or answer text (G6).
No answer within 30 seconds, or an explicit pass, hands the question to the person. See
[question support by harness](harness-tool.md#when-the-child-asks-a-question). G8 is unchanged.

**How agents are run (owner, 2026-11-24).**

- An agent a person opens is a real TUI in a herdr-core terminal. Where the harness allows it,
  approvals also go through a hook or the server.
- ACP is used only when an agent calls another agent through Ovis's tool, and for runs no person
  is watching.
- People see an ACP run in Ovis's web chat and approval cards. The keeper program it runs under has
  no shared terminal screen of its own: its terminal shows one status line, and F4 there opens the
  session as the real TUI.
- A child's conversation shows in the sidebar under its parent.

Related decisions:

- D15, D16, D17 (ACP drive). The direction above turns D15 toward drive by Ovis for children an
  agent asks for and for unattended runs. The ACP agent process lives under a keeper program in a
  herdr-core terminal (plan 13, D16 (b)), so an Ovis server restart does not end its turn. Adapters
  (`claude-agent-acp`, `codex-acp`) are installed by the user; Ovis does not download them (D17).
- D20: how another machine is reached. hc machines come first, then a PC-to-PC path over the Ovis
  relay as H6.
- D9: how far hooks go. The turn-end hook in the G-rules and
  [results](#where-wait-and-result-come-from) assumes D9 reaches (c).

## What Ovis is in this contract

Ovis does not orchestrate (D22, received 2026-11-23). What to do and who does it is decided by an
orchestrator (dori, omo, a skill) or by the agent itself. Ovis has three roles (plan 12.1):

1. **The window people look through.** People see every agent, including the ones agents start,
   and answer their approvals. An agent a person opens is a real TUI in a herdr-core terminal that
   people can step into. An agent Ovis drives over ACP is drawn in Ovis's chat view, under its
   parent; F4 in its keeper's terminal opens it as the real TUI.
2. **The place agents get tools.** Ovis puts tools into an agent when it starts it (today the browser
   tool; next the harness tool and the memory tool).
3. **The safety rails.** Limits, human approval and a record for every agent an agent starts.

The harness tool therefore offers one start, one send and one result at a time, done safely. It has
no schedule, automatic retry, fan-out, "look at the result and decide the next step", no
approval verb and no machine commands (plan 12.2). If any of these comes in, Ovis has become an
orchestrator. A message a caller sends while its child's turn runs waits behind that turn (FAP
`delivery: follow_up`, at most eight per child) and goes, unchanged, when the turn ends: the order
is the caller's, and Ovis decides nothing about what to send.

**Where ACP stands.** ACP is a secondary channel beside the terminal (plan 10, 13; this replaces
the earlier "ACP is not Ovis's path"). In this contract it is four things:

- **The vocabulary.** Sessions, turns, `session/update` kinds, permission option kinds and stop
  reasons use ACP's names, whatever the transport.
- **How the harness tool drives a child (owner, 2026-11-23).** For a harness that speaks ACP
  (`drive` includes `acp`), Ovis runs the child as its ACP client. That changes plan 12.4 as
  follows:
  - The ACP connection is Ovis's. The calling agent holds none: it gets no socket, no ACP command
    and no adapter to run, only the harness tool's answers.
  - Every `session/request_permission` becomes a card for a person, with the agent's one-time
    options only (`allow_once` and `reject_once`). The calling agent sees only
    `waiting_human` (G8 holds).
  - Ovis adds no approval of its own, so a child that requests nothing ends with no card.
    See [the per-harness defaults](harness-tool.md#child-defaults-and-approvals) for what can
    run unasked. Claude, agy, Gemini CLI, Kimi Code and Qwen Code must report `default`, Kiro `vibe`, and Prime Agent, which has no modes, no mode. A full-access mode, an unreported
    starting mode or Copilot's separate Allow All setting stops the launch. The keeper checks
    again before registration and refuses a prompt if the mode has changed or Allow All is on.
  - Ovis offers the agent no client file or terminal methods (`fs/*`, `terminal/*`). ACP v2 drops
    them anyway (plan 10.1).
  - A harness without ACP is driven in a terminal instead (see the fallback after the schema).
- **A read channel.** An agent Ovis has no transcript reader for can be read with `session/list` and
  `session/load` once M13 shows that is safe (A2, D14). That surfaces as `transcript: "acp"` in the
  capabilities.
- **The keeper.** Each ACP child runs under a small keeper program in a herdr-core terminal
  (plan 13). The keeper owns the agent process, logs the messages with numbers so a reconnect can
  ask from where it left off, and shows one status line. An orchestrator that wants to drive an
  agent as data itself can use the same keeper.

Still blocked: the calling agent becoming the ACP client itself through Ovis and taking the child's
approvals ("option 1"). Ovis's tool never offers that. An agent with a shell can still run
`<agent> acp` on its own, as it can run `hc run`; nothing here stops that, and Ovis does not see it.

What ACP drive costs (plan 10.3): while driven over ACP, the child has no TUI to type into, and
menus, sign-in screens and other TUI-only features are out of reach. F4 hands the session to the
real TUI; whether each harness opens an ACP-made session there is **(unverified)** (M14).

## Schema draft

Per D21 (a), the source of truth would be one JSON Schema file, `shared/harness-contract.schema.json`
**(proposal)**, from which `bun run generate:types` writes `shared/harness-contract.generated.ts`,
the way it already writes `server/herdr-core/hc-api.generated.ts` from `scripts/hc-schema.json`
(read, `scripts/generate-protocol-types.ts`). Two generator rules carry over: an enum becomes a
union widened with `(string & {})`, so a value from a newer side still flows; and a caller that meets
a value it does not know falls back to the terminal level instead of failing (plan 11.4).

The draft is written below as TypeScript for reading.

```ts
// Every --json line and every MCP tool answer is one of these, one JSON object per line.
type Envelope<K extends string, B> = { contract: "fap/1" | "ovis-harness/0"; kind: K } & B;   // fields fap/1 added: see "fap/1" above

// ---- identity --------------------------------------------------------------
interface Machine {
  id: string;                 // stable id; names may repeat
  name: string;
  reach: "local" | "hc-ssh" | "hc-via" | "relay";   // "relay" only after H6
  online: boolean;
  versions: { ovis?: string; hc?: string; herdr?: string };
}

interface Harness {
  kind: string;               // catalog kind: "claude", "codex", "opencode", ...
  version: string | null;
  installed: boolean;
  signed_in: boolean | null;  // null: the harness gives no way to tell
  capabilities: Capabilities;
}

interface SessionRef {
  address: string;            // terminal address "machine/t7"; for an ACP child, its keeper's terminal
  drive: "terminal" | "acp";  // how this child is driven
  machine: string;            // Machine.id
  harness: string;            // Harness.kind
  version?: string;           // harness executable version read at launch, absent when unknown
  agent_session_id: string | null;  // only when a reader proved it, never guessed by folder or time
  parent: string | null;      // address of the terminal that started it
  started_by: "human" | "agent";
}

// ---- capabilities: read flags, never harness names (rule 4 of plan 11.1) ----
interface Capabilities {
  level: "terminal" | "structured";             // what this harness gets here, now
  drive: ("terminal" | "acp")[];                // "acp": Ovis can be its ACP client on this machine,
                                                // directly or through an adapter the user installed
  acp_protocol: 1 | 2 | null;                   // the version it answered `initialize` with
  transcript: "none" | "file" | "acp";
  approvals: ("keys" | "hook" | "acp")[];       // every path that answers some approval
  turn_end: "strong" | "weak" | "none";          // how far "the turn ended" can be trusted
  turn_end_from: ("acp" | "hook" | "reader" | "terminal")[];
  model_switch: "none" | "launch" | "session";
  resume: boolean;
  images: boolean;
  slash_commands: boolean;
  subagents: boolean;
  tool_delivery: ("mcp" | "shell")[];           // how the harness and browser tools reach it
  browser_tool: boolean;
  memory_tool: boolean;                         // false until U2
}

// ---- state, turns and results ---------------------------------------------
type SessionState =
  | { state: "idle" | "working" | "done" | "gone"; turn: number | null }
  | { state: "waiting_parent"; turn: number | null; on: "question"; question?: ChildQuestion }
  | { state: "waiting_human"; turn: number | null; on: "approval" | "question" };
  // A parent learns only that the child waits for a person, never the card itself (G8).

interface ChildQuestion {
  id: string;                 // opaque, for this request and field only
  prompt: Untrusted;
  choices: Untrusted[];       // zero-based indices for answer
  multiple: boolean;
  accepts_text: boolean;
}

interface SendAccepted {           // `send` answers "received", never the result (rule 1)
  accepted: true;
  turn_id: string;
  key: string | null;              // the caller's key; the same key again types nothing (rule 2, G7)
  duplicate: boolean;              // true when this key was already sent
}

interface TurnResult {
  turn_id: string;
  stop_reason: "end_turn" | "cancelled" | "refusal" | "max_tokens" | "max_turn_requests"
             | "gone" | "unknown";           // ACP's reasons, plus Ovis's own two
  end_from: "acp" | "hook" | "reader" | "terminal";     // what said the turn ended
  answer_from: "acp" | "reader" | "terminal" | null;    // what supplied final_message
  final_message: Untrusted | null;
  usage: { tokens?: number; cost?: { amount: number; currency: string } } | null;
                                             // shown only where the harness reports it (ACP usage_update)
}

interface Untrusted {               // G11: another agent's words are data, never instructions
  untrusted: true;
  from: string;                     // SessionRef.address
  text: string;
}

interface TranscriptPage {
  items: SessionUpdate[];
  next: string | null;              // cursor; resume with (session, turn, cursor) after a drop
}

type SessionUpdate =                // ACP's names
  | { type: "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk"; text: Untrusted }
  | { type: "tool_call" | "tool_call_update"; id: string; title: string; status: "pending" | "in_progress" | "completed" | "failed" }
  | { type: "plan"; entries: { content: Untrusted; status: string }[] }
  | { type: "native"; harness: string; value: unknown };   // passed through, meaning not promised

interface Screen { cols: number; rows: number; text: Untrusted }

// ---- safety ---------------------------------------------------------------
type Scope = "view" | "start" | "send" | "start_elsewhere";   // never "approve" (D19)

interface Grant {                    // what the policy allows, and where
  scope: Scope;
  where: { session: string } | { project: string } | { machine: string };
}

interface Limits {                   // D23, decided 2026-11-24; no other limit
  depth: 1 | 2 | 3;                  // default 1
  child_minutes: number;             // default 60
  calls_per_minute: number;          // per run; default 30
}

interface AuditRecord {              // G6: one per start, send and stop
  at: string;                        // ISO time
  run: string;                       // the calling run's id (its token names it)
  parent: string;                    // SessionRef.address
  child: string;
  machine: string;
  harness: string;
  verb: "start" | "send" | "stop";
  turn_id: string | null;
  stop_reason: TurnResult["stop_reason"] | null;
}

interface Refusal {
  error: {
    code: "tools_off" | "not_granted" | "approval_required" | "waiting_human"
        | "depth_exceeded" | "time_limit" | "rate_limited"
        | "ancestor_target" | "self_target" | "not_owner" | "taken_over"
        | "unknown_session" | "unknown_contract";
    message: string;
  };
}
```

The four rules the schema serves (plan 11.1; Ovis and hc already keep them):

1. `send` answers "received" and a turn id. A result changes only on evidence tied to that turn
   (read, [the third contract](agent-commands.md#the-three-contracts)).
2. When unsure, read before sending again. `send` takes the caller's key so a retry cannot type twice.
3. Attaching never takes over. A send waits while a person types; `--takeover` stays a person's act.
4. Capabilities say what is true. A flag that is on and then fails is a bug.

### Capability flags

A caller decides what to offer from the flags, never from the harness's name: no `if kind ===
"claude"` in a caller, in Ovis's screens or in a skill. Ovis announces only what it can prove on
this machine now; a flag it has not proven reports its safe value (`none`, `false`, the empty
list), so today's flags understate rather than overstate. A control whose result Ovis cannot draw
is not offered. `harnessCapabilities` in `server/agent-tools/harnesses.ts` builds every harness's
flags in that one place. This section was read at `origin/main` 7d9229772 (2026-11-25), not at the
commit named at the top.

Since FAP stage 3 the facts come from one description file per first-class agent,
`shared/agents/<id>.json` (checked against `$defs.AgentDescription` in the schema file by
`shared/agent-descriptions.test.ts`): its wires in the order they are tried, each ACP launch
(command, adapter, environment, ordinary and full-access modes, config options, session meta, own
daemon) and each terminal wire (launch with the arguments that pin the ordinary mode, how the mode
is held: pinned, told by the hook, or none; reader; ranked turn-end sources; `sdk` side channel;
approvals; input rules; interrupt), with the versions it was measured on. `resolveHarness`, the
mode tables, the callable harness lists and the default grant read them. Adding an agent is a file
plus fixtures. What a harness reports is the file intersected with proof on this PC, built in
`harnessCapabilities` alone:

What `agent_harnesses` reports today, and from what:

| Flag | Reported today | From |
|---|---|---|
| `drive` | `acp` when its file's ACP launch resolves here; `terminal` when its file has a terminal wire whose mode is pinned, told or absent and its program is here; in that order | `resolveHarness` and `terminalOpens` (`server/agent-tools/harnesses.ts`) |
| `tier` | The best tier a new child gets here: A for ACP, or a terminal wire whose `sdk` serves this version; B with a reader; C without; one lower when the version is outside the file's `tested` window (an ACP wire measured only through its adapter keeps its tier, as Ovis does not read the adapter's version; a wire never measured drops one). `null` when nothing opens | `harnessTier`, `childTier` |
| `level` | `structured` with ACP drive or a served `sdk`, else `terminal` | as `drive` |
| `acp_protocol` | `1` with ACP drive, else `null` | the version the checked launches answered; not read again from each launch's `initialize` |
| `approvals` | `keys` always; `hook` when the approval hub has an adapter for the harness (Claude Code, pi, OmO, omp), whether or not the launched version gets the hook; `acp` with ACP drive. Codex's app-server answers are not announced yet | `approvals.handles` (read, `server/approvals/hub.ts`) |
| `transcript` | `acp` with ACP drive, `file` with a terminal wire that has a reader, else `none` | the file |
| `turn_end`, `turn_end_from` | `strong` with ACP drive; else `weak` from the terminal wire's sources (`sdk` where the version runs on its server, `hook` only where the hub has the hook), `none` without any. `turn_end` is the end a path always gives, never the best it sometimes gives: a Codex or Claude terminal result is mostly `strong`, but a task typed before Codex's server knows the thread, or a server that is down, ends `weak` | the file and the approval hub |
| `tool_delivery`, `browser_tool` | `mcp` and `shell` for a browser-tool harness (Claude Code, Codex, Copilot) or with ACP drive; `browser_tool` for the first three. OmO and pi report none, though their launch extension adds the server (`server/agent-tools/launch.ts`) | `BROWSER_TOOL_AGENTS` (read, `shared/browser-tools.ts`) |
| `model_switch`, `resume`, `images`, `slash_commands`, `subagents`, `memory_tool` | the safe value (`none`, `false`) | not gathered per harness yet (H4) |

What a caller can read from these without a flag of its own:

- **A pending approval survives an Ovis restart** when it came through `acp`: the keeper holds the
  request until a client answers it, and the restarted server takes the keeper up again and rebuilds
  the unanswered requests from the keeper's log (read, `crates/acp-keeper/README.md`,
  `server/acp/client.ts`). A `hook` request held when the server stops does not survive as data:
  Claude Code's own terminal dialog stands (read, `server/approvals/hub.ts`), while the pi, OmO
  and omp extensions take the hub's empty answer as a denial (read, `server/approvals/pi.ts`,
  `server/approvals/omo.ts`, `server/approvals/omp.ts`).
- **Answers come as data** through `hook` or `acp`. `approvals` lists the paths this contract
  announces, not every path: Codex's app server and a pending OpenCode v2 form are answered as data
  too (`server/approvals/codex.ts`, `server/opencode-service.ts`), while they report only `keys`.
- **How far "done" can be trusted** is `turn_end`: `weak` means a caller reads the result before it
  sends again (rule 2).
- **Switching the model inside a session** is `model_switch: "session"`. No harness advertises it
  through this contract yet, so an agent caller does not offer it. Ovis's own chat still offers
  the pickers it can draw as cards (`/model` for omp, for one).

**Fallback when ACP is missing.** `start` uses ACP only when the harness's `drive` includes `acp`.
Otherwise the child is a real TUI in a herdr-core terminal and is driven as one:

- `send` goes through the terminal input path.
- `wait` and `result` come from the hook, the reader or hc's turn count.
- `TurnResult.end_from` and `answer_from` name which of them answered.

The calling agent uses the same verbs either way and reads `drive` on the `SessionRef`. The same
fallback applies when the ACP start fails, for example a missing adapter or an `initialize` with no
answer.

Built in `fap/1` for every agent whose description has a terminal wire with its mode held (owner
decision 4 of the FAP design): Claude Code, Codex, OmO and omp (`server/agent-tools/drivers/terminal.ts`).
A program that does not tell its version is not opened: a pin is measured on a version. An `open` without `wire` takes ACP where it works here
and otherwise this wire; a `/0` `start` stays ACP only. How each holds its mode, recorded in an
isolated HOME against a saved full-access setting (`server/agent-tools/fixtures/`):

| Agent | Launch | Held by | Turn ends from |
|---|---|---|---|
| Claude Code | `claude --permission-mode default` | the flag, and the hook tells the mode with every prompt | hook + hc agreeing (`strong`), else one alone (`weak`) |
| Codex | `codex --sandbox workspace-write --ask-for-approval on-request -c approvals_reviewer="user"`, on its own app server (0.169 to 0.171) | the flags, which outrank a saved `never`, `danger-full-access` and `auto_review` | `sdk`: a task goes as `turn/start` and its own `turn/completed` ends it (`strong`; `unknown` where the server said it failed); a task sent before the server names a thread is typed and ends from hc (`weak`). Once the server is up, a task it does not take (its thread is not at rest, another is shown, a person took over) is refused, never typed. Tier A only where the launch went through the server |
| OmO | `omo --permission-preset read-only` (reads freely, asks before edits and shell) | the flag, above a saved `full-access`, OmO's default | hook (its runs) + hc |
| omp | `omp --approval-mode always-ask` | the flag (omp's runtime layer), above a saved `yolo`, omp's default | hc alone after the grace (`weak`): its hook tells no turns |

OpenCode's TUI is described too, with its service as its rank (a) source for a person's pane (`ls`
says tier A while Ovis has proven the pane's service), but it is no agent's child: OpenCode 2.2.2
allows everything but `.env` reads by default, and no launch flag or environment pins an asking
mode for one launch (`OPENCODE_PERMISSION` is gone, and the shared service owns the configuration).
FAP opens OpenCode over ACP only. pi is described the same way: it has no permission modes (it
runs every tool unasked; Ovis's hook holds only shell commands), so neither a pin nor a hook holds
an ordinary mode, and it is a person's TUI only. Settings lists, and the default grant includes,
only agents some wire can open for an agent.

**One contract per driver.** `server/agent-tools/drivers/contract.test.ts` replays a recording per
agent version (`fixtures/terminal/`, recorded with `OVIS_FAP_TRACE` set: every fact the driver saw)
on the recording's clock (the trace file is the recorder's own, written 0600, and holds the session's
words: it is for recordings in an isolated HOME), and the same script (open, two sends, read each result, interrupt) must
give the recorded tier, receipts, turn ids, ends and answers. `child.contract.test.ts` runs that
script over every recorded ACP adapter. The rules below were first built for Claude Code:

- `open` runs `claude --permission-mode default` with the approval hook, under the caller's pane
  (`parent`, with `no_notify` so hc types no note into the parent), labelled `ovis.fap=<uid>` and
  `ovis.owner=agent`, under the parent's tab or in a new tab of the caller's own workspace. It
  answers once the TUI reported its first status. That the flag outranks a default mode the person
  saved was recorded on 2.1.330 (`server/agent-tools/fixtures/claude-2.1.330-permission-mode.json`).
- `send` types one line through hc's own input path (never `force`, never `caller`) and refuses,
  typing nothing: Claude's command characters (`/`, `!`, `#`) at the start, more than one line, a
  control character, a dialog on screen (`waiting_human`), a running turn (`busy`), and a session
  whose hook reports a mode other than `default` (`not_granted`). The receipt's `delivery` is
  `started` when hc saw the TUI start working, else `typed`.
- A turn ends `strong` only when Claude's Stop hook for the prompt that began after our send agrees
  with a second source (hc's OSC 7501 status left `working`, or the transcript holds the answer);
  one source alone is `weak`; hc alone ends it only after the hook had 15 s. A dialog never ends a
  turn. `final_message` is the transcript text after our own entry and before the next one.
- The hook's end is weighed as it comes, not at hc's next report: OmO tells hc it rests 10-20 ms
  before its hook tells the end, and a background job can keep hc quiet for minutes after. A run
  the hook tells began while no turn is open (the agent woke itself) is kept as a turn of its own,
  ended by its hook with hc at rest, its answer the agent's words written after it began; with no
  hook end (a restart lost the hook), hc's rest for 15 s ends it, weak, as `unknown`.
- Not built yet: answering the child's questions (`unsupported`; a person answers in Ovis),
  multi-line tasks, handing a child back after a person took it over, reading the mode Codex's
  server tells (`thread/settings/updated`) or OmO's extension can read, and a terminal wire for
  agents without a description file.

## Three harnesses

Claude Code and Codex because they are the two largest readers (plan 8.22); OpenCode as the third
because it speaks ACP directly and takes no MCP server on its command line, so it shows the two
paths the other two do not. The plan offered agy or OpenCode for the third.

| | Claude Code | Codex | OpenCode |
|---|---|---|---|
| Transcript (`transcript`) | `file`: `claude-transcript` (read, `server/claude-transcript.ts`, `server/claude-store.ts`) | `file`: `codex-transcript` (read, `server/codex.ts`) | `file`: `opencode-transcript` (read, `server/opencode.ts`); `acp` also possible after M13 (plan 10.1: `opencode acp`, v1, loadSession, list) |
| Approvals (`approvals`) | `keys` for every dialog (`server/dialogs/`); `hook` for Bash requests through the PermissionRequest hook, via the approval hub that any agent's adapter can join (read, `server/approvals/claude.ts`, `server/approvals/hub.ts`) | `keys` (read, `server/dialogs/`) | `keys`; a pending OpenCode v2 form is answered natively (read, `docs/agent-commands.md`, `server/opencode-native.ts`) |
| Turn end (`turn_end`, `turn_end_from`) | `strong` once the `Stop` hook is in (plan 12.4, H5); today `weak`, from the reader and hc's turn count | `weak`: reader and hc's turn count. Codex documents a `Stop` hook (plan 13.4, unverified in use) | `strong` for a v2 pane: its own service's turn-completion events (read, `server/opencode-native.ts`); `weak` otherwise |
| Tools at launch (`tool_delivery`) | `mcp` (`--mcp-config <file>`) and `shell` | `mcp` (`-c mcp_servers.…`) and `shell` | `shell` only: its `mcp` commands write its own settings, which Ovis does not touch (read, `shared/browser-tools.ts`) |
| Browser tool (`browser_tool`) | yes | yes | no (same reason) |
| Drive (`drive`) | `acp` only through the `claude-agent-acp` adapter, which the user installs (plan 10.1); else `terminal` | `acp` only through the `codex-acp` adapter, which the user installs (plan 10.1); else `terminal` | `acp` direct, `opencode acp`, which answered `initialize` with protocol 1 on this PC (plan 10.1); `terminal` too |
| Resume (`resume`) | yes, `POST /api/sessions/resume`, bound to the pane's store (read, `server/session-history-routes.ts`) | unverified for this draft | unverified for this draft |
| Model switch, images, slash commands, subagents | Not filled in. H4 gathers them per harness; until then they report the safe value (`none` / `false`). | same | same |
| Level when the reader fails | `terminal`: `screen` and `send` keep working | same | same |

The two harnesses the goal names first:

| | Gemini CLI | agy (Antigravity) |
|---|---|---|
| In Ovis today | Catalog entry (`shared/agent-catalog.ts`); no transcript reader, so a person's Gemini pane stays a terminal. | Catalog entry (read, `shared/agent-catalog.ts`); transcript reader `agy-transcript` (read, `server/agy.ts`); installed on this PC. |
| ACP | `gemini --acp` answered `initialize` and opened sessions in mode `default` (0.71.1, recorded in `server/agent-tools/fixtures/gemini-0.71.1-*`); without a sign-in `session/new` answers `-32000`, reported as `signed_in: false`. | **(unverified)**. Only others' lists say it attaches over ACP (`agy acp` on the ACP site's client list; T3 Code's docs); nobody has run it. |
| Drive | `acp` for a child an agent starts; `terminal` for a person's pane | `terminal`, with its reader for results, until `agy acp` answers `initialize` |

## Commands and the code they use

Two faces (plan 11.3). People and scripts get read-only commands (H1). Agents Ovis starts get
`ovis agent` and MCP tools of the same names (H2, H3). Both answer with the schema above. The first
build is thin: each command calls a route this PC's Ovis server already has. Today `ovis` has 11
subcommands (read, `scripts/plugin.ts`: start, stop, status, pair, link, logout, recover, confirm,
phone, phone-setup, tui); these join them.

| Command | Answers | Existing path | New work |
|---|---|---|---|
| `ovis machines` | `Machine[]` | `GET /api/machines` (`server/machine-api.ts`, `server/machines.ts`); hc `machine.list` | Map each PC's way in to `reach` |
| `ovis harnesses [--on m]` | `Harness[]` | `GET /api/agent-catalog` (`server/agent-catalog-routes.ts`, `shared/agent-catalog.ts`), `GET /api/agents` (`server/agents-routes.ts`); another PC through the `/api/machines/<id>/` proxy (`server/dispatch.ts`) | `capabilities`, built today from scattered facts: `BROWSER_TOOL_AGENTS` (`shared/browser-tools.ts`), which `source` a reader yields (`shared/protocol.ts`), the hook (`server/approvals/hub.ts`) |
| `ovis ls [--on m]` | `SessionRef[]` with `SessionState` | `GET /api/session`, whose herdr-core snapshot carries `parent_pane_id` and the turn count (`server/herdr-core/snapshot.ts`, `shared/agent-roster.ts`); `GET /api/pane/summary` (`server/pane-routes.ts`) | `started_by` |
| `ovis read <s> --state` | `SessionState` | the snapshot's agent status; `GET /api/pane/prompt` for a waiting approval or question (`server/prompt.ts`) | Collapse to the five states |
| `ovis read <s> --transcript` | `TranscriptPage` | `GET /api/pane/conversation` (`server/pane-routes.ts` → `server/conversation.ts`) | Map Ovis turns to ACP update kinds; mark text `Untrusted` |
| `ovis read <s> --result` | `TurnResult` | the conversation's last turn | Bind it to a `turn_id`; take the end from the hook where there is one |
| `ovis read <s> --screen` | `Screen` | `GET /api/pane/read` (`server/pane-routes.ts`) | none |
| `ovis agent machines` / `harnesses` / `ls` / `read` | as above | as above | Run token checks (G2). While the child waits on an approval, `read --screen` and `--transcript` answer `waiting_human` with no text (G8) |
| `ovis agent start --harness h [--on m] [--cwd d] ["task"]` | `SessionRef` | this PC: `POST /api/tab/create` or `/api/workspace/create` with `agent` (`server/workspace-routes.ts` → `agentLaunch` in `server/agent-launch.ts`), first message checked by `firstMessageFault` (`shared/launch-rules.ts`); another machine: hc `terminal.run` with `on` (`server/herdr-core/machine-scope.ts`) | Terminal drive: pass hc's `parent` (Ovis reads it today but never sets it), with `labels` for the run. ACP drive on this PC, which has no code in Ovis today: run the keeper in a new herdr-core terminal (hc `terminal.run` with `parent`), which starts `<agent> acp` (or the user's adapter) on a pipe; then `initialize` with no `fs`/`terminal` client capabilities and with `subagents`, then `session/new`. Both drives: G2 to G5 and G10 checks, and an approval card for `--on` (G3). |
| `ovis agent send <s> "task" [--key k]` | `SendAccepted` | `POST /api/pane/input` (`server/pane-routes.ts`; keeps the Claude rewind-dialog refusal); hc `terminal.send` takes `caller` and waits for a person (plan 11.1) | `turn_id` and the caller key (the one route the plan says must be new); G7 and G9 checks; refused with `waiting_human` before any text is typed while the child waits on an approval (G8). ACP drive: `session/prompt`, sent once per key |
| `ovis agent wait <s> [--turn id]` | `SessionState` when the turn ends, needs its parent (`waiting_parent`), needs a person (`waiting_human`), or the wait times out | `server/agent-tools/turns.ts` | Only the parent gets the question ID, prompt and choices. A permission request never returns a parent question. |
| `ovis agent answer <s> --question-id <id> [--choice n]` | `answered` for a field, or `waiting_human` after a pass | The run's private harness tool; `server/acp/questions.ts` | While `waiting_parent`, use the zero-based choice, `--choices 0,2`, or `--text` when offered. Omit all three to pass. The child's mode must still match its launch. |
| `ovis agent result <s> [--turn id]` | `TurnResult` | as `ovis read --result` | as above. ACP drive: the stop reason and the turn's `agent_message_chunk`s, converted in the one place plan A1 names (today that code sits inside `server/grok.ts`, which reads Grok's `session/update` file) |
| `ovis agent ask --harness h [--cwd d] "task" [--key k]` | `TurnResult` | none: it is `start`, `send`, `wait` and `result` above in one call | The one tool the goal names **(proposal)**. One harness, one task, one answer; no retry, queue or fan-out (it is not orchestration). It leaves the child running for a follow-up `send` until `stop` or the G5 time limit. |
| `ovis agent stop <s>` | `{ stopped: true }` | `POST /api/pane/close` (`server/pane-routes.ts`) | Refuse any session this run did not start (`not_owner`). ACP drive: `session/cancel` for a running turn, then `session/close` and end the keeper |
| *(no verb)* approve | Only a person, in Ovis's screens | `POST /api/pane/prompt/answer` (`server/prompt.ts`); the Claude hook card | none; the tool never gets it (G8). ACP drive: Ovis answers `session/request_permission` with the `optionId` the person picked on the card, which needs an ACP source for the card (plan A5) |
| *(no verb)* `exec`, `file` | hc's own commands | `hc exec --on`, `hc file … --on` | none; Ovis does not reopen them (plan 11.4) |

Removed in revision 2 and not coming back in this contract: `ovis run`, `turn`, `wait`, `events`,
`approve`, `cancel` and `stop` as human commands (they read as Ovis handing out work), and a TS SDK
face (orchestrators wrap the command or the MCP tool themselves).

### Where wait and result come from

- **ACP drive:** the `session/prompt` response ends the turn with its stop reason (`end_from: "acp"`, `answer_from: "acp"`).
  The answer is the turn's `agent_message_chunk`s. Both are data, with no screen reading.
- **Terminal drive:** "hook plus reader" (plan 12.4). The hook says early that the turn ended and
  the reader takes out the answer. A harness with neither falls back to the terminal level, hc's
  status and turn count, and `turn_end` says so.

### How the tool reaches an agent

- MCP: at launch, for harnesses that take a server on the command line (Claude, Codex, Copilot), the
  way the browser tool is added (read, `withBrowserTool` in `server/agent-launch.ts`); for OmO and pi,
  an extension written for the launch and added with `-e`, which registers the server for that run
  (`pi.registerMcpServer`, `server/agent-tools/launch.ts`). Ovis never writes an agent's own settings.
- Shell: `ovis agent` for any agent with a shell. Its run token must be in the terminal's environment.
  herdr's `agent.start` takes no environment (plan 12.2), so the first version is herdr-core terminals
  only.

## Safety rules G1–G12

These apply only to calls made through Ovis's tool. A shell agent can call `hc run --on` itself and
bypass limits and approval; it stays visible, but nothing here stops it. Whether hc can enforce
anything is unverified (plan 12.3, 8.25). The run token tells runs apart; it does not stop another
program of the same OS account (as R20).

| # | Rule | Default (D23) | Enforced at | Proof (G12) |
|---|---|---|---|---|
| G1 Visible | Every agent an agent starts shows under its parent in the sidebar. A terminal child is a real TUI in a herdr-core terminal that a person can step into and take over at any time. An ACP child is drawn as a chat in Ovis's view, and a person can cancel it at any time. | always | Terminal: `start` sets hc `parent`; the sidebar already nests by `parent_pane_id` (read, `shared/agent-roster.ts`, `src/components/AgentSidebar.tsx`). A child on another PC has no parent there (hc parents stay on one machine): it shows in that PC's Other terminals, and this PC's ledger names the run that opened it. ACP: the keeper's terminal, started with `parent`, so the same nesting applies; its chat and cards in Ovis, F4 for the real TUI. | A started child of either drive appears under its parent; one started on another machine shows its parent. |
| G2 Local delegation by default | An agent caller may view (list, state, transcript), start and send locally by default. The policy includes the ACP launch harnesses but does not bypass launch checks. With a valid run token, a parent may still stop a child it started after a switch to `view`, a lower depth limit or removal of the child's harness. | `start` on this PC; saved `view` and `off` stay in effect | Start and send check the run token and grant; stop checks the token and child ownership. Agent callers are a new kind of principal: neither `drive` nor `watch` (read, `shared/access.ts`). | An explicit view-only grant still refuses `start` and `send` with `not_granted`. |
| G3 Other machine | Starting on another machine goes through a person's approval card showing who, which machine, which harness, the folder and what task. Only the owner answers it, Deny first: Allow once starts one session there, once; "Always allow this agent on <PC>" lets that agent (its run) start there with no card until the owner removes the pair in Settings (at once: its sessions there take no more tasks) or the run ends. Every start is audited. | card, or the owner's Always allow for that agent and PC | `open {on, key}`: the card shows on the caller's pane through the approval card surface (`server/agent-tools/cards.ts`); the other PC's own Ovis runs the child for the `pc` principal (its own children only, a leaf), a machine with no Ovis runs it through hc with results marked `fidelity: "guess"`. | Zero starts elsewhere without an approval. |
| G4 Depth | An agent may start agents only while its depth is below the limit. At the default of 1, a child cannot start agents; at 2 or 3, descendants may start agents until the limit. | 1, settable to 3 | Depth carried in the run token, one more for each generation. | Past the depth, `depth_exceeded`, at 1, 2 and 3. |
| G5 Limits | No limit on running children per parent (owner decision 2026-11-24); 60 minutes per child; cost shown wherever the harness reports it, with no cost cap. Past a limit no new work is taken and a person is told; a running child is never killed. | 60 min | `start` and `send`. | Past the limit, `time_limit`, and the running child still runs. |
| G6 Record | Each parent → child act is recorded: who, machine, harness, when, turn id, stop reason. What was sent is in the session's own transcript and is not copied. | always | `AuditRecord` on every start, send and stop; a screen for it in H3. | Every start, send and stop leaves exactly one record. |
| G7 No loops | Sending to an ancestor or to oneself is refused. The same key types once. Calls per minute are limited. | 30/min per run | `send`, using the `parent` chain and the key store. | `ancestor_target`, `self_target`, a repeated key gives `duplicate: true` and types nothing, a burst gets `rate_limited`. |
| G8 Only people approve | The tool has no approval verb. A child's approval request goes to a person as a card; the parent only sees `waiting_human`. While a child waits on an approval, the parent's `send` is refused before any text is typed, and `read --screen` and `--transcript` return no text. For an ACP child, Ovis is the only ACP client: each `session/request_permission` becomes a card with one-time choices only. The calling agent never holds the connection or sees the request. Exact scope: this covers the requests that reach Ovis; a call the harness's own settings already allow never asks. | always | Schema: no approve scope. The server and keeper own the ACP connection. | No verb exists, and the parent's view of a waiting child holds no card content. A `send` types nothing and a screen read returns no dialog text. With a fake ACP agent, the card waits for a person, not the parent. A turn with no request ends with no card. |
| G9 People win | A send waits while a person types in that terminal; once a person takes over, the parent's sends are refused. For an ACP child, a person's cancel or card answer wins over the parent; after a person cancels a turn, the parent's next send is refused until a person resumes the child. | always | The existing send path and attach claims (`server/input-guard.ts`, hc `terminal.send`); for ACP, the server's client. | A send during typing waits; after take-over, `taken_over`; after a person cancels an ACP turn, `taken_over`. |
| G10 Off switch | Setting the policy to `off` turns the whole tool off and revokes every agent caller's token at once. Look-only (`view`) turns off starting and sending. | `start` on this PC | Settings, checked before every verb. | With the policy `off`, every verb is `tools_off` and old tokens fail. |
| G11 Untrusted text | `read` and `result` mark another agent's words as data so they do not read as instructions. | always | `Untrusted` wrapper in the schema; the skill text says how to treat it. | Every text field from another session is `Untrusted`. |
| G12 Tests | Removing any one guard turns a test red. Each state change has a test: off then on, parent ends first, child on another machine, late answer, and for ACP children the Ovis server restarting mid-turn (the keeper keeps the turn) and an adapter that never answers `initialize` (falls back to terminal drive). | n/a | the H2 and H3 test suites, in an isolated session (`mkdtempSync` state, `port: 0`). | Guard-removal run per guard. |

### Known risks for H2

The same few gaps keep turning up in other tools that let one agent run another. H2 checks each:

- **Depth survives the process boundary.** Depth travels in the run token, so a shell or helper
  process inside a child that calls `start` with the child's token is still refused
  (`depth_exceeded`).
- **A child starts in its own harness's default mode.** The person's rules still apply. Ovis
  refuses an ACP child in a known full-access mode at start and refuses `send` if the mode
  differs from the one the child started in.
- **Cards only offer one-time choices.** No delegated permission answer applies to future calls. (This is about a child's permission cards; the owner's Always allow for starts on another machine, G3, is his own standing answer, listed and removable in Settings.)
- **A child waiting on a person wakes its parent.** `wait` returns as soon as the child is
  `waiting_human`, so a parent does not sit blocked on an approval nobody has seen.
- **Grandchildren are visible.** Ovis announces `subagents` in ACP `initialize`, so a harness's
  own subagents show as sessions under the child, and their permission requests come to Ovis's
  cards. They do not count toward Ovis's depth, because Ovis cannot stop them, but people see and
  approve them.

H2's exit tests come from these rules and risks: "local delegation by default, explicit view
stays read-only", "refused past the depth, also from a process inside the child", "the same key
types once", "waits while a person
types", "a child's mode does not widen on a later send", "a parent's `wait` returns when its child
waits on a person", and for ACP drive "a permission request reaches only the card" and "a read-only
ask ends with no card". H3 adds "zero starts elsewhere without approval" and
"no new work past a limit". H2 and H3 change an HTTP contract and touch authentication, so both need
the owner's word and a real review (plan 4.7).
