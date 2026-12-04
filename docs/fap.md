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
| `request_answer` | `send` with a question `answer`, under the same checks |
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
  desktop app's built-in one, or the one the server runs), or the person's own Chromium browser
  (Chrome, Edge, Brave, ego lite, Vivaldi, Chromium) once they chose it under Settings → Browser and
  opened it to agents from `chrome://inspect/#remote-debugging`: each agent tab is then a window of
  its own in it, every request of the tab, its frames, workers and popups is screened by the same
  rules, a socket to a refused address closes the tab, and turning it off closes only the agents'
  windows. A debugger cannot hold a socket before it connects, so such a socket's handshake may already have gone
  when the tab closes; WebRTC traffic and a name the browser resolves again after Ovis checked it are not screened:
  a page an agent opens there reaches what any page the person opens in that browser reaches. Where that is too
  much, the Ovis browser (its proxy screens every connection) is the one to choose. A chosen browser that is closed or did not let Ovis in answers `browser_unreachable`
  with the step to take; Ovis never falls back to another browser. One still asking the person to allow Ovis answers
  `browser_unreachable` as `device_unavailable` after 20 s: the asking goes on for two minutes, and a call made once
  they pressed Allow goes through. The calls drive it for the pane the caller runs in: Ovis
  connects to the browser's own endpoint with that pane's grant, the one a browser tool of the
  agent's would use, so the caller sees and drives only its own tabs, they show under its pane in the
  Browser panel, a tab a person took waits for them, and the block list holds. The pane is the run's
  for a token (an agent Ovis starts, while agent tools are on: its token goes when they are turned
  off), or the proved pane for a process hc started (Linux and macOS), whatever Let agents call other
  agents says: the Built-in browser setting, or the person's own browser chosen, is their switch (`ovis_code: browser_off`), and a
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
  `device_unavailable` with `reason: delivery_unknown`.
- **Content blocks** ([Content][content]): use `content` instead of `prompt` on `thread_create`
  or `message` on `thread_send`. A create without either opens the thread without a first turn.
  When resuming with `session`, `content` starts a turn on the resumed thread under the same
  rules as a first `prompt`. `harnesses` lists extra block types in `capabilities.content`.
  ACP children take `image`, `audio` and embedded `resource` only when their own `initialize`
  answer offers them; the harness row shows the latest connected child's capabilities, or none
  until Ovis has seen them. A local Claude Code terminal takes PNG, JPEG, GIF and WebP through
  the chat's private paste files. Other terminals, attached FAP spec agents and sends to another
  PC's children take only text and resource links. A create on another PC takes `prompt`, not
  `content`, so the person sees the entire first message on the approval card. It uses that PC's
  default model and reasoning and never sends a deferred first message after approval.
  On text-only paths Ovis joins their text and link
  URIs by blank lines; a terminal without verified multiline input refuses the whole prompt
  rather than typing separate messages. A block the child cannot take answers `unsupported`
  with `details.reason: content_unsupported`. If a send would need to queue blocks, Ovis refuses it with
  `content_queue_unsupported` so the caller can wait and send them intact.
  The limits are 5 MiB decoded per block, 20 MiB decoded per message and 32,768 bytes of joined
  text. The direct HTTP `POST /api/fap` server ceiling is 64 MiB for the encoded body, including
  the envelope; the local socket also admits content calls within a shared 64 MiB request budget.
  A device still starts threads in Ovis and sends to ACP children from their chat, not this route.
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
- **Attached agents** ([Spec files][spec-files]): a spec file in `~/.config/ovis/drivers/` can attach
  an agent that speaks FAP itself (`wire: "fap"`) or ACP (`wire: "acp"`). The file alone grants
  nothing: a lead agent may open it while the person has Lead agents on, and any other agent only
  once the person lists the ID in its grant. See the [example and limits](#attached-agents).

## Attached agents

Save `~/.config/ovis/drivers/my-agent.json` with an unused ID and the installed agent's command:

```json
{
  "fap": 1, "id": "my-agent", "label": "My ACP agent", "wire": "acp",
  "command": ["my-agent", "acp"],
  "acp": {
    "versions": [1, 2],
    "presets": { "read-only": { "mode": "plan" }, "full-access": { "mode": "bypass" } }
  }
}
```

`harnesses` lists the agent with its label and `origin: "external"`; it is `available` when its
executable resolves. Invalid files, reserved built-in IDs and `wire: "terminal"` are listed in
`rejected`. Relative executable and interpreter script paths belong to the spec's folder, not the
child's working folder. `env` adds variables to the launch; `usage` and `default_model` are listing
metadata for ACP, not launch settings.

An ACP attachment runs in the same local hc keeper as a built-in ACP child. Ovis speaks ACP v1
only (`acp.versions` defaults to `[1]` and must include `1` when given). The child starts in the
agent's ordinary mode. Ovis sets `acp.presets.read-only.mode` before the first task if given, and
refuses agents that start in a mapped wider mode or report no mode at all. The keeper rechecks the confirmed mode before
each delegated prompt. Only `read-only` is offered; wider presets answer `unsupported` even for a
lead. ACP permission requests are advisory: only a person can answer them in Ovis, but the agent
can act without asking. Only attach a program you trust. Preset `args` and `config` are
not applied at launch (a `read-only` preset that names no `mode` is rejected), `acp.reasoning` does not enable a reasoning control, and `acp.fs` does not
enable client file methods. A native FAP attachment still starts `read-only` and can take a wider
preset when a lead asks for one.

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
- **Requests** ([Requests][requests]): `thread_create` takes `requests: "wait"` and shows that
  setting on the thread. Leaving it out does the same, unlike the spec's `preset` default.
  Neither `"preset"` nor `{ answer_ms }` is offered (`unsupported`, `request_fallback_unsupported`):
  Ovis sends no fallback answer. It still passes an unanswered parent question to a person as
  before; that is not an answer and does not set a deadline on the person's card.
  With event vocabulary 1 there are no `request` or `request_resolved` lines. `events` with
  `until_idle` wakes on `waiting_parent` or `waiting_human`; read `thread_read` for pending
  `requests` beside the thread. The parent sees its child's question as an `elicitation`;
  a device can also see the cards meant for a person, including `permission`. Card ids stay the
  same as in Ovis, and the agent's words are marked untrusted under `ovis`.
  `request_answer` takes one listed `option_id` (a zero-based choice as a string), or
  `answer: { action: "accept", content: { option_ids?, text? } }` for multiple choices or
  custom text. A text answer can also be sent as a string. Comments and dismissal are not
  supported; use `thread_send` with a question ID and no choice to pass it to a person.
  A retry of a known settled question reports `already_answered` with `details.outcome`; Ovis
  keeps recent outcomes, not a separate request log. Unknown IDs report `not_found` with
  `details.request_id`; invalid picks report `invalid_arguments`. If nothing can deliver the
  answer, it reports `approval_unavailable`.
  An agent can neither allow nor reject a permission request (`scope_denied`, reason
  `preset_ceiling`, `ovis_code: waiting_human`): Ovis's ceiling for agents is no permission
  answers. As before, people answer in Ovis's card UI, not through device FAP.
  `capabilities.ovis_requests` gives the policy and whether the harness has an ACP wire for
  parent questions; the question must still be offered to this parent.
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
  a thread act only on the caller's own children. `request_answer` accepts `all_scope` without
  widening access. `max_bytes` is accepted and not applied: a read pages the
  transcript its own way. `summary` is accepted and not kept with the turn.
- **Waits** ([Receipts][receipts], "Waiting instead") last at most 45 seconds per call;
  `wait.ended: false` says to read again.
- **Native FAP attachments' turns.** Ovis starts the agent's process for each turn and closes its input when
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
- **Resume**: `sessions({ harness, cwd?, limit? })` lists the native ids of this run's closed terminal
  children whose sessions Ovis could identify, newest first (`session`, `cwd`, `updated_at`). Ovis
  keeps at most 64 records on this PC. `thread_create({ harness, session })` continues one in its
  original folder, in the ordinary terminal mode, without replaying the old history into FAP's event
  log. It cannot be combined with `fork_from`. The same starter run must own the record: restarting
  in the same pane grants nothing, and a person's history stays on the person's own Ovis surface
  (`scope_denied`, `ovis_code: not_owner`). An in-progress resume or a live pane reporting the session
  answers `busy` (`ovis_code: busy`). `capabilities.resume` marks terminal harnesses Ovis can launch
  here with their resume command (Claude Code, Codex, OmO or omp); Codex resumes through its CLI,
  not Ovis's app server. Pi has a CLI resume flag but no delegated terminal mode Ovis can hold.
  ACP, attached FAP drivers, other PCs and a person's FAP device do not offer adoption; an unlisted
  harness's `sessions` answers `unsupported` with `details.op`.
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
  `structured_output`, `strict_schema`, `content`, `ovis_requests`); the rest of Ovis's flags are under `ovis.capabilities`.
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
[requests]: https://github.com/sisyphuslabs/fap/blob/main/docs/protocol/requests.mdx
[thread-setup]: https://github.com/sisyphuslabs/fap/blob/main/docs/protocol/thread-setup.mdx
[link]: https://github.com/sisyphuslabs/fap/blob/main/docs/protocol/link.mdx
[spec-files]: https://github.com/sisyphuslabs/fap/blob/main/docs/examples/spec-files.mdx
