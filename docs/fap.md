# FAP in Ovis

FAP (for agent protocol) is the specification by [Sisyphus Labs](https://github.com/sisyphuslabs) for
running agents in the background: [sisyphuslabs/fap](https://github.com/sisyphuslabs/fap) (FAP v1,
checked against its `main` at `bbd0d3b`, 2026-12-01).
Ovis follows that spec for what a caller sees and keeps its own implementation and safety layer.
This page lists only what Ovis adds and where it differs; for the calls themselves, read the spec.
A second host is held to [Schema][schema], "What a host must offer": Ovis offers every core call
there, and a call it leaves out answers `unsupported` with `details.op`.
How a child is run and held is in [Ask another coding agent](harness-tool.md), the design record and
the safety rules in [Harness contract](harness-contract.md).

## Where the calls are

| Caller | How |
| --- | --- |
| An agent Ovis launched (Claude Code, Codex, Copilot, OmO, pi) | MCP tools named as the spec's calls |
| Any shell in that launch, or a pane hc started | `ovis agent call <name> [--params '<json>']`, the JSON on stdin otherwise; the browser calls also as `ovis browser <verb>`. `"$OVIS_CLI"` is the same command where a shell profile left `ovis` off the PATH |
| A program on the hub's socket | one line `{"contract": "fap", "token" or "principal": "pane", "verb": "<call>", "args": {...}}` |
| A person's device | `POST /api/fap` with `{"contract": "fap", "verb", "args"}` |

Each call rides on Ovis's own calls (`server/agent-tools/fap-face.ts`), so every rule of the
[safety rules](harness-contract.md#safety-rules-g1g12) holds whichever name is used:

| Spec call | Ovis's own call |
| --- | --- |
| `harnesses`, `devices` | `harnesses`, `machines` |
| `thread_create` | `open`, then `model` for `model` and `reasoning` |
| `thread_send` | `send` |
| `thread_read` | `read` of the state (with the wait), the result and the transcript |
| `thread_interrupt`, `thread_close` | `interrupt`, `close` |
| `thread_rename` | the name kept with the child in Ovis's ledger |
| `thread_set_model`, `thread_set_reasoning` | `model` |
| `thread_list` | `ls` |
| `events` | the events stream |

## Ovis's extensions

- **`ovis` on every answer**: the session reference (wire, tier, owner, place, parent), its state
  (`waiting_human` and `waiting_parent` included), the audit receipt, and on a turn its trust:
  `stop_reason`, `end_from`, `turn_end` (`strong` or `weak`) and `fidelity` (`exact`, `derived`,
  `guess`). The turn's words come again as Ovis's untrusted text, marked as another agent's.
- **Extra parameters**: `thread_create` takes `wire`, `place` and a lead's `env`; `thread_send` takes
  `answer` to answer the child's question instead of a message; `thread_read` takes `what` and `turn`
  for one of Ovis's views (state, transcript, result, screen, a lead child's reports).
- **Extra calls**: `ovis_report` (a lead's child reports to its lead) and `ovis_claim` (a restarted
  lead takes its child back), offered only while the person has Lead agents on.
- **Browser calls**: `ovis_browser_open`, `_snapshot`, `_click`, `_hover`, `_type`, `_press`,
  `_select`, `_wait`, `_screenshot`, `_tabs`, `_back` and `_evaluate` drive the Ovis browser (the
  desktop app's built-in one, or the one the server runs) for the pane the caller runs in: Ovis
  connects to the browser's own endpoint with that pane's grant, the one a browser tool of the
  agent's would use, so the caller sees and drives only its own tabs, they show under its pane in the
  Browser panel, a tab a person took waits for them, and the block list holds. The pane is the run's
  for a token (an agent Ovis starts, while agent tools are on: its token goes when they are turned
  off), or the proved pane for a process hc started (Linux and macOS), whatever Let agents call other
  agents says: the Built-in browser setting is their switch (`ovis_code: browser_off`), and a
  Browser tool of None for the caller's agent (the run's, or the one detected in the pane) refuses
  them (`not_granted`). A pane's own grant lasts as long as the pane. A snapshot is the page's
  accessibility tree as an outline whose refs (`e12`) the acting calls take; refs are never reused
  for one grant, and a ref that is not in the last outline of the tab acted on is `not_found`
  (`stale_ref`). Calls of one pane run one after another; one whose caller gave up before its turn
  does nothing (`given_up`). Page text, titles and evaluate results and errors are the page's
  untrusted text. A screenshot is written to a file only the user reads (its `path`; the MCP door
  also sends the picture). A pane makes at most 120 browser calls a minute, counted apart from the
  agent calls. An agent Ovis starts with the built-in browser as its Browser tool gets the calls on
  its `ovis-agent` door, and with agent tools off on a door of its pane with the browser calls
  alone (`agent-mcp --pane`); no Playwright MCP is added for it, but on Windows and the herdr
  runtime, which have no agent tool socket. Not offered: another PC's agent's runs, a server on another machine of herdr-core,
  and Windows (`ovis browser` says so). Neither file uploads, dialogs, frames inside the page nor
  the console are offered yet.
- **Extra event lines** ([Events][events]): Ovis's facts keep their own kinds (`session_opened`, `state`,
  `session_closed`, `report`, `claimed`, `missed`, `heartbeat`), with `epoch` and the rest under
  `ovis`. A stream armed with `until_idle` also ends when the child waits on a person or on its
  parent, with that state under `ovis`, so the caller is woken for the card.
- **Errors** ([Errors][errors]): a refusal from one of Ovis's own checks carries Ovis's code in
  `details.ovis_code` (`not_owner`, `taken_over`, `waiting_human`, `depth_exceeded`, ...); an error
  about the call itself (an unknown call or parameter, a schema, a long message) carries only the
  spec's details. Ovis's refusals map onto the spec's codes: refusals of
  a person's rule (owner protection, take-over, the policy, depth, time and rate limits, a waiting
  card) are `scope_denied`, an unknown session `not_found`, a call that may have reached the agent
  `device_unavailable` with `reason: delivery_unknown`. Content blocks ([Content][content]) are not
  taken yet: `content` on `thread_create` or `thread_send` answers `unsupported` with
  `details.param: "content"`.
- **Safety**: a person's terminal (`ovis.owner=user`) and a child a person took over refuse an
  agent's send, interrupt and close; only a person answers a permission card (G8); a start on
  another PC waits for the owner's card or his Always allow (G3); a person's device acts as that
  person, with its own principal in the audit log.
- **Antigravity (`agy`)**: an agent opens it like any other harness, through its supported
  interface only: the unmodified `agy acp` over ACP. FAP never reads or reuses Antigravity's OAuth
  tokens and calls none of its undocumented internal RPCs (such as the language server's
  `ForkConversation`), as [Antigravity's FAQ](https://antigravity.google/docs/faq) asks of
  third-party software.
- **Late frames** ([Prompt turn][prompt-turn], "A queued prompt"; [Events][events], "Rules of the
  stream"): an attached agent's output or end that carries a `turn_id` naming another turn is dropped,
  and before the agent acks a prompt only its `session` frame is read, so a late `turn_ended` never
  ends the next (queued) turn. `turn_id` on agent frames is optional.
- **Attached agents** ([Spec files][spec-files]): an agent that speaks FAP itself is attached with a
  spec file in `~/.config/ovis/drivers/` (only `wire: "fap"`; a `wire: "terminal"` file is listed under `rejected`,
  since Ovis cannot hold its permission mode). The file alone grants nothing: a lead agent may open it
  while the person has Lead agents on, and any other agent only once the person lists it in its
  grant. It starts `read-only`; a wider preset is a lead's to ask, as the write mode is.

## Where Ovis differs

- **Queue** ([Prompt turn][prompt-turn], "Sending a turn"; [Steering][steering]). A send while a turn runs (or while the child waits on a person's card), with `delivery`
  `follow_up`, or `auto` to an agent that cannot steer, waits behind it as its own turn and goes when the turn ends, oldest first:
  the receipt says `delivery: follow_up` and names the turn `<child id>.q<n>`, which `thread_read`
  (`status: queued` until it goes), `events` and the receipt's `result_path` keep naming once it runs.
  A child holds at most eight (`ovis_code: queue_full`); closing it drops them. A queued message goes
  only while the run that sent it still owns the child and may still send to it; one that can no longer
  go (the person took the child over, the grant or the run ended, Ovis stopped while sending it) ends
  as an `error` turn, readable under its queued id, and is never sent twice. A call from another PC's
  run is never queued here: it answers `busy`, as Ovis's earlier calls without `delivery` do. `auto`
  to an attached FAP agent whose spec says `steer: true` steers the running turn instead (an unkeyed
  send, under the same checks as any send; one the agent declines is queued). `delivery: steer` works only on
  an agent that speaks FAP itself and said `steer: true`, and only while a turn runs;
  `expected_turn_id` is refused. A receipt's `delivery` is what the agent confirmed.
- **Permission presets.** A child runs in its harness's ordinary mode, which asks a person. It reads
  as `read-only`, the nearest of the spec's four presets, though the spec's `read-only` declines every
  ask: `ovis.mode` on the thread says which mode it is (`ordinary`, `write`, `accept-edits`, `auto`).
  `full-access` is a lead agent's write mode. `accept-edits` and `auto` open a terminal child in the
  agent's own mode of that name, pinned by its launch (Claude Code `--permission-mode acceptEdits` /
  `auto`, OmO `--permission-preset accept-edits` / `auto`); like the write mode they are a lead
  agent's. Claude Code's hook tells its mode with every prompt, so a prompt told in another mode is
  stopped before it runs and later sends are refused; OmO's is held by its launch flag alone. What each mode lets through is the agent's own rule (OmO
  5.1.86's `auto` still asks before a file edit). Each harness lists in `capabilities.presets` only the
  presets it can hold here; another, and any preset wider than `read-only` on another PC, answers
  `unsupported`. What the agent still asks goes to a person, as in every mode (G8). A create that names
  no preset gets the ordinary mode, never the spec's default of `full-access` ([Schema][schema], "What
  a host must offer"): a wider mode is always asked for.
- **Closing** ([Thread setup][thread-setup], "Closing"). A plain `thread_close` of a thread whose turn
  runs (or waits on a person) answers `closed: false`, `reason: turn_running`; `force: true` ends the
  turn and drops queued messages; `graceful: true` waits for the turn first, in whole seconds and at
  most 45. A child on another PC, and a session a person's device closes, close at once (a device's
  `graceful` is refused). A closed thread is dropped, not archived: a second close, a read or a send
  names nothing (`not_found`). The answer has no `canceled_turns`.
- **Threads** ([Thread setup][thread-setup], "Naming and addressing") are Ovis's sessions, named by
  their address (`t12`, or `<pc>/t12` on another PC), or by the name their owner gave them, which is
  never a session's address. A prefix names nothing. `alias` is refused. `thread_list` lists every
  agent session the caller may view and takes `all_scope` without changing that; the calls that act on
  a thread act only on the caller's own children and do not take `all_scope`. `max_bytes` is accepted and not applied: a read pages the
  transcript its own way. `summary` is accepted and not kept with the turn.
- **Waits** ([Receipts][receipts], "Waiting instead") last at most 45 seconds per call;
  `wait.ended: false` says to read again.
- **Attached agents' turns.** Ovis starts the agent's process for each turn and closes its input when
  the turn ends, also while more turns wait, so the agent keeps its conversation only through its
  `session` frame. Its `assistant`, `tool` and `usage` frames stay with Ovis: `events` tells facts
  (no `assistant`, `tool` or `steered` lines), and a turn has no `usage` or `failures` of the spec's
  shape (the last usage frame is under `ovis.usage`). A `canceled` end reads as `interrupted`.
- **Events** ([Receipts][receipts], "The JSON event stream"): `from_turn` says which turn's end ends
  an `until_idle` stream; it does not replay from that turn.
- **Models** are read from a running agent, never from a list of Ovis's own: `models` answers with
  what the caller's running child of that harness offers (`ovis.from_thread` names it), and with
  `unsupported`, `reason: models_unlisted`, while the caller runs none.
- **Forks**: `fork_from` names one of the caller's own threads of the same harness on this PC, whose
  agent already told its session; the new child opens in a terminal on a copy of that session where
  the agent's launch can fork one (Claude Code `--resume <session> --fork-session`), which
  `capabilities.fork` says per harness. Any other answers `unsupported`.
- **Structured output** ([Prompt turn][prompt-turn], "Structured output"): `thread_create` takes `json_schema`, kept with the thread so every send carries
  it, on this PC only. A Codex child on its own server holds its final message to the schema itself
  (`structured_output: native`, `strict_schema: true`): a schema it cannot take (a root that is not an
  object, an object without `additionalProperties: false` or without every property in `required`,
  `oneOf`, `allOf`, `not`, `if`/`then`/`else`, `anyOf` at the root, more than 10 levels of nesting)
  is refused before the thread starts, with `details.path` and `details.needs`; Ovis never rewrites a
  schema. A schema that reaches a Codex child without that check is asked for in the prompt instead. Every other child is asked in its
  prompt, on the same line, to end with one fenced JSON block (`prompted`). Either way the turn's last
  fenced block (of any language), or else JSON at the end of its answer, is checked against the schema: `structured_output`
  when it holds, else `structured_error` says why, and the turn still ends as it did. Ovis checks
  `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, the length,
  count and range keywords, `anyOf`, `oneOf` and `allOf`; a schema with any other keyword (`$ref`
  among them, and `pattern`, whose regex would run on the server unbounded), or over 8 KiB, is
  refused. An answer longer than Ovis keeps is not checked (`structured_error` says so); the outcome is
  worked out once, as the turn ends, and kept with the turn.
- **Not offered**: `skills`, `handover`, `memory`, `writes`, `checks`,
  `thread_retract`, `thread_receipt`, the fleet calls and `threadPort`; `install` installs the
  reference host itself and is no FAP call (the spec says so). Nor is the link ([Other
  machines][link]: `hello`, the pipe frames, `subscribe`): a thread on another PC is opened with
  `thread_create`'s `device` over Ovis's own route, and an answer lost there is `delivery_unknown`
  whether or not the call went out. A harness row's `capabilities` holds
  only what Ovis can say (`steer`, `resume`, `fork`, `presets`, `placement`, `live_reconfigure`,
  `structured_output`, `strict_schema`); the rest of Ovis's flags are under `ovis.capabilities`.
- **Files** ([Receipts][receipts], "The result file"): `result_path`, `events_path` and `watch_command` come only for the caller's own children
  on this PC (a child on another PC tells its turns there), and are deleted when the child is closed.
  The events file stops growing at 1 MiB; the stream still tells every event. A watch wakes the caller
  once the turn's result file is written. A device gets its events on its WebSocket (`fap-events`), not from
  `events`.

## Earlier names

Ovis's earlier calls answer as before for one release: `fap/1` (`open`, `send`, `read`, `interrupt`,
`close`, `model`, `report`, `claim`, the `agent_*` MCP tools and `ovis agent <verb>`) and
`ovis-harness/0` (`start`, `wait`, `result`, `ask`, `answer`, `stop`).

[schema]: https://github.com/sisyphuslabs/fap/blob/main/docs/protocol/schema.mdx
[content]: https://github.com/sisyphuslabs/fap/blob/main/docs/protocol/content.mdx
[errors]: https://github.com/sisyphuslabs/fap/blob/main/docs/protocol/errors.mdx
[events]: https://github.com/sisyphuslabs/fap/blob/main/docs/protocol/events.mdx
[prompt-turn]: https://github.com/sisyphuslabs/fap/blob/main/docs/protocol/prompt-turn.mdx
[steering]: https://github.com/sisyphuslabs/fap/blob/main/docs/protocol/steering.mdx
[receipts]: https://github.com/sisyphuslabs/fap/blob/main/docs/protocol/receipts.mdx
[thread-setup]: https://github.com/sisyphuslabs/fap/blob/main/docs/protocol/thread-setup.mdx
[link]: https://github.com/sisyphuslabs/fap/blob/main/docs/protocol/link.mdx
[spec-files]: https://github.com/sisyphuslabs/fap/blob/main/docs/examples/spec-files.mdx
