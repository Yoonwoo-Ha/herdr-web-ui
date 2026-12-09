# FAP in Ovis

FAP (for agent protocol) is the specification by [Sisyphus Labs](https://github.com/sisyphuslabs) for
running agents in the background: [sisyphuslabs/fap](https://github.com/sisyphuslabs/fap) (FAP v1,
as of its `main` at `bbd0d3b`).
Ovis follows that spec for what a caller sees and keeps its own implementation and safety layer.
This page lists only what Ovis adds and where it differs; for the calls themselves, read the spec.
A second host is held to [Schema][schema], "What a host must offer": Ovis offers every core call
there, and a call it leaves out answers `unsupported` with `details.op`.
How a child is run and held is in [Ask another coding agent](harness-tool.md); the shapes of Ovis's
calls and answers are in `shared/harness-contract.schema.json`.

## Where the calls are

| Caller | How |
| --- | --- |
| An agent Ovis launched (Claude Code, Codex, Copilot, OmO, pi) | MCP tools named as the spec's calls |
| Any shell in that launch, or a pane hc started | `ovis agent call <name> [--params '<json>']`, the JSON on stdin otherwise. `"$OVIS_CLI"` is the same command where a shell profile left `ovis` off the PATH |
| A program on the hub's socket | one line `{"contract": "fap", "token" or "principal": "pane", "verb": "<call>", "args": {...}}` |
| A person's device | `POST /api/fap` with `{"contract": "fap", "verb", "args"}` |

Each call rides on Ovis's own calls (`server/agent-tools/fap-face.ts`), so the same checks hold
whichever name is used.

## Ovis's extensions

- **`ovis` on every answer**: the session reference (wire, tier, owner, place, parent), its state
  (`waiting_human` and `waiting_parent` included), the audit receipt, and on a turn its trust:
  `stop_reason`, `end_from`, `turn_end` (`strong` or `weak`) and `fidelity` (`exact`, `derived`,
  `guess`). The turn's words come again as Ovis's untrusted text, marked as another agent's.
- **Extra parameters**: every call's arguments, Ovis's own included, are `fap_calls` in the schema.
- **Extra calls**: `ovis_report` (a lead's child reports to its lead) and `ovis_claim` (a restarted
  lead takes its child back), offered only while the person has Lead agents on.
- **Extra event lines** ([Events][events]): Ovis's facts keep their own kinds (`$defs.FapEvent`, and
  `missed` and `heartbeat`), with `epoch` and the rest under `ovis`. A stream armed with `until_idle` also ends when the child waits on a person or on its
  parent, with that state under `ovis`, so the caller is woken for the card.
- **Errors** ([Errors][errors]): a refusal from one of Ovis's own checks carries Ovis's code
  (`$defs.RefusalCode`) in `details.ovis_code`; an error
  about the call itself (an unknown call or parameter, a schema, a long message) carries only the
  spec's details. Ovis's refusals map onto the spec's codes: refusals of
  a person's rule (owner protection, take-over, the policy, depth, time and rate limits, a waiting
  card) are `scope_denied`, an unknown session `not_found`, a call that may have reached the agent
  `device_unavailable` with `reason: delivery_unknown`.
- **Content blocks** ([Content][content]): a create with neither `prompt` nor `content` opens the
  thread without a first turn; after `session`, `content` starts a turn like a first `prompt`.
  `capabilities.content` lists what each harness takes. ACP children take `image`, `audio` and
  embedded `resource` only when their `initialize` answer offers them; a local Claude Code terminal
  also takes PNG, JPEG, GIF and WebP. Other terminals, attached FAP agents and other PCs take text
  and resource links, joined by blank lines, and a terminal without verified multiline input refuses
  a multi-line prompt rather than typing separate messages. A create on another PC takes `prompt`,
  not `content`, so the person sees the whole first message on the approval card; it uses that PC's
  default model and reasoning. A block the child cannot take answers `unsupported`
  (`content_unsupported`), and blocks that would have to queue are refused
  (`content_queue_unsupported`). A device starts threads in Ovis, not through this route.
- **Safety**: a person's terminal (`ovis.owner=user`) and a child a person took over refuse an
  agent's send, interrupt and close; only a person answers a permission card; a start on
  another PC waits for the owner's card or his Always allow; a person's device acts as that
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

- `harnesses` lists the agent with `origin: "external"`, `available` when its executable resolves.
  Invalid files, reserved built-in IDs and `wire: "terminal"` are listed in `rejected`.
- Relative executable and script paths belong to the spec's folder. `env` adds launch variables;
  `usage` and `default_model` are listing metadata.
- An ACP attachment runs in the same local hc keeper as a built-in ACP child, over ACP v1 only
  (`acp.versions` defaults to `[1]` and must include `1`).
- It starts in the agent's ordinary mode. Ovis sets `acp.presets.read-only.mode` before the first
  task, refuses an agent that starts in a mapped wider mode or reports no mode, and rechecks the
  mode before each prompt.
- Only `read-only` is offered; wider presets answer `unsupported`, even for a lead. Preset `args`
  and `config` are not applied (a `read-only` preset without `mode` is rejected), and
  `acp.reasoning` and `acp.fs` enable nothing.
- ACP permission requests are advisory: only a person answers them in Ovis, but the agent can act
  without asking. Only attach a program you trust.
- A native FAP attachment starts `read-only` and can take a wider preset when a lead asks for one.

## Where Ovis differs

- **Queue** ([Prompt turn][prompt-turn], "Sending a turn"; [Steering][steering]): a send while a turn
  runs or a card waits (`follow_up`, or `auto` to an agent that cannot steer) waits as its own turn,
  `<child id>.q<n>`, and goes when the turn ends, oldest first. It goes only while its run still owns
  the child and may send to it; otherwise it ends as an `error` turn and is never sent twice. Closing
  the child drops the queue. A call from another PC's run is never queued: it answers `busy`.
  `delivery: steer`, and `auto`, steer only an attached FAP agent whose spec says `steer: true`, while
  a turn runs, and only an unkeyed send: a keyed `auto` is queued, a keyed `steer` refused. An `auto`
  steer the agent declines is queued; a declined `steer` answers `busy`. `expected_turn_id` is refused. A receipt's `delivery` is what the agent confirmed.
- **Permission presets**: a child runs in its harness's ordinary mode, which asks a person, and reads
  as `read-only`, the nearest spec preset; `ovis.mode` says which mode it is. A create without a
  preset gets the ordinary mode, never the spec's default `full-access` ([Schema][schema], "What a
  host must offer"). `full-access` (a write mode), `accept-edits` and `auto` are a lead agent's; the
  last two open a terminal child in the agent's own mode of that name, pinned at launch, and a
  Claude Code prompt its hook reports in another mode is stopped. What each mode lets through is the
  agent's own rule. `capabilities.presets` lists the presets a harness can hold here; any other, and
  anything wider than `read-only` on another PC, answers `unsupported`. What the agent still asks
  goes to a person.
- **Requests** ([Requests][requests]): only `requests: "wait"`, also the default; Ovis sends no
  fallback answer (`unsupported`, `request_fallback_unsupported`). An unanswered parent question goes
  to a person, with no deadline. There are no `request` event lines: `until_idle` wakes on
  `waiting_parent` or `waiting_human`, and `thread_read` lists pending `requests`. A parent sees its
  child's question as an `elicitation`, its words marked untrusted; a device also sees a person's
  cards. `request_answer` takes
  no comment or dismissal; `thread_send` with a question ID and no choice hands the question to a
  person. A settled question answers `already_answered` with `details.outcome`. An agent never
  answers a permission request (`scope_denied`, `preset_ceiling`, `ovis_code: waiting_human`): people
  answer those in Ovis's cards. `capabilities.ovis_requests` gives the policy.
- **Closing** ([Thread setup][thread-setup], "Closing"): a plain close of a thread whose turn runs or
  waits on a person answers `closed: false`, `reason: turn_running`; `force` ends the turn and drops
  the queue; `graceful` waits for the turn first. A child on another PC, and a close from a person's
  device, close at once (a device's `graceful` is refused). A closed thread is dropped, not
  archived: a later call on it answers `not_found`. There are no `canceled_turns`.
- **Threads** ([Thread setup][thread-setup], "Naming and addressing") are Ovis's sessions, named by
  their address (`t12`, or `<pc>/t12` on another PC) or the name their owner gave them; a prefix
  names nothing and `alias` is refused. `thread_list` lists every agent session the caller may view;
  a call that acts on a thread acts only on the caller's own children, and `all_scope` widens
  nothing. `max_bytes` and `summary` are accepted and not applied.
- **Waits** ([Receipts][receipts], "Waiting instead"): `wait.ended: false` says to read again.
- **Native FAP attachments' turns**: Ovis starts the agent's process for each turn and closes its
  input when the turn ends, so the agent keeps its conversation only through its `session` frame.
  Its `assistant`, `tool` and `usage` frames stay with Ovis: `events` tells facts only, a turn has no
  spec-shaped `usage` or `failures` (the last usage is under `ovis.usage`), and `canceled` reads as
  `interrupted`.
- **Events** ([Receipts][receipts], "The JSON event stream"): `from_turn` says which turn's end ends
  an `until_idle` stream; it does not replay from that turn.
- **Models** are read from a running agent: `models` answers with what the caller's running child of
  that harness offers (`ovis.from_thread`), and `unsupported` (`models_unlisted`) while it runs none.
- **Forks**: `fork_from` names one of the caller's own threads of the same harness on this PC whose
  agent told its session; the child opens on a copy of that session where the agent's launch can
  fork one (`capabilities.fork`). Any other answers `unsupported`.
- **Resume**: `sessions` lists this run's closed terminal children whose native sessions Ovis
  identified, newest first. `thread_create` with `session` continues one in its original folder and
  ordinary mode, without replaying its history into the event log, and never with `fork_from`. Only
  the run that started it owns the record (`scope_denied`, `ovis_code: not_owner`); a person's
  history stays on the person's own Ovis surface. A resume in progress, or a live pane with that
  session, answers `busy`. `capabilities.resume` marks the terminal harnesses Ovis can resume here
  (Codex through its CLI); ACP, attached FAP drivers, other PCs and a person's device do not offer
  it, and an unlisted harness's `sessions` answers `unsupported`.
- **Structured output** ([Prompt turn][prompt-turn], "Structured output"): a thread's `json_schema`
  goes with every send, on this PC only. A Codex child on its own server holds its final message to
  it (`structured_output: native`, `strict_schema: true`), and a schema it cannot take is refused
  before the thread starts, with `details.path` and `details.needs`: a root that is not an object,
  an object without `additionalProperties: false` or without every property in `required`, `oneOf`,
  `allOf`, `not`, `if`/`then`/`else`, `anyOf` at the root, or more than 10 levels of nesting. Every
  other child is asked in its prompt to end with one fenced JSON block (`prompted`). Either way the
  turn's last fenced block, or else JSON at the end of its answer, is checked once as the turn ends:
  `structured_output` when it holds, else `structured_error`, and the turn still ends as it did.
  Ovis checks `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, the
  length, count and range keywords, `anyOf`, `oneOf` and `allOf`; a schema with any other keyword
  (`$ref` and `pattern` among them) or over 8 KiB is refused, and Ovis never rewrites one. An answer
  longer than Ovis keeps is not checked.
- **Not offered**: `skills`, `handover`, `memory`, `writes`, `checks`, `thread_retract`,
  `thread_receipt`, the fleet calls, `threadPort` and the link ([Other machines][link]); `install` is
  no FAP call. A thread on another PC is opened with `thread_create`'s `device` over Ovis's own
  route, and an answer lost there is `delivery_unknown`. A harness row's `capabilities` holds only
  what Ovis can say; Ovis's own flags (`$defs.Capabilities`) are under `ovis.capabilities`.
- **Files** ([Receipts][receipts], "The result file"): `result_path`, `events_path` and
  `watch_command` come only for the caller's own children on this PC and are deleted when the child
  is closed. A watch wakes the caller once the turn's result file is written. A device gets its
  events on its WebSocket (`fap-events`), not from `events`.

## Limits

- A child queues at most eight messages (`ovis_code: queue_full`).
- A wait, and a `graceful` close, lasts at most 45 seconds per call.
- Content: 5 MiB decoded per block, 20 MiB decoded per message, 32,768 bytes of joined text.
- `POST /api/fap`: 64 MiB for the encoded body, envelope included; content calls on the local socket
  share a 64 MiB request budget.
- Resume keeps at most 64 records on this PC.
- A child's events file stops growing at 1 MiB.

## Earlier names

Ovis's earlier calls still answer: `fap/1` (`open`, `send`, `read`, `interrupt`, `close`, `model`,
`report`, `claim`, the `agent_*` MCP tools and `ovis agent <verb>`) and `ovis-harness/0` (`start`,
`wait`, `result`, `ask`, `answer`, `stop`). Their shapes are `tools` and `legacy_tools` in the schema.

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
