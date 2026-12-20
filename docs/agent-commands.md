# Agent commands in Chat

How the chat lists an agent's `/` commands and skills, sends them, and says what became of them.
It covers every agent the bridge knows (Claude Code, Codex, OpenCode, pi, omp, OmO, gjc, Hermes,
Grok, Antigravity, Devin CLI, Command Code, GitHub Copilot CLI and Letta Code) and is written for
people who change that code.
For what a user sees, read the [user guide](guide.md#features).

## The three contracts

Everything here rests on three rules. A change that breaks one of them is a bug, whatever it fixes.

1. **The catalog describes forms, not just names.** Each row of `GET /api/pane/commands`
   ([`SlashCommand`](../packages/protocol/slash-commands.ts)) says how each typed form behaves: bare, with a given
   subcommand, or with any other argument. A form needs nothing (`none`), opens a dialog a reader
   knows (`dialog`, naming the reader), or is not known (`unknown`). Terminal-only commands are
   omitted from the Chat catalog rather than listed as a separate terminal group.
2. **A command goes as data where the agent takes it as data, and is typed everywhere else.**
   Where the pane's own agent session has an API route for a command, and the bridge reaches that
   session, Chat sends the command there ([Commands sent as data](#commands-sent-as-data)).
   Everything else is typed into the pane exactly as the user would, through the same submit path
   as any message. A request that reached nothing (no verified session, no connection, a refusal
   before anything ran) falls back to typing; one that may have reached the agent is never typed
   as well, so a command never runs twice. The same holds for a plain message Ovis hands to a
   Codex app server it started ([`apps/host/approvals/codex.ts`](../apps/host/approvals/codex.ts)).
3. **An outcome changes only on evidence tied to that send.** Sending a command records
   `accepted` and nothing more. A later state needs evidence that belongs to this send, listed
   under [Outcome states](#outcome-states-and-their-evidence). A screen that changed, an idle agent
   or a timer proves nothing.

## Commands sent as data

[`apps/host/panes/command-data-send.ts`](../apps/host/panes/command-data-send.ts) decides, per send, whether a
command has a data route (`commandDataRoute`) and sends it (`sendCommandAsData`); the composer
types it otherwise. Only a send that is exactly one command, with no `@skill`, is routed. A 4xx
answer or a connection that never opened types the command; no answer after the connection opened
(`timeout`) or a 5xx (`command_failed`) is never typed again, and the chat keeps the text. A model
or agent picked in OpenCode's terminal but not yet sent there is not used by a routed command,
where the TUI's own Enter would commit it first.

### Codex on its own app server

Codex has no request that runs a slash command by name. A pane Ovis started on a Codex app server
of its own ([`OVIS_CODEX_APP_SERVER`](guide.md#configuration)) sends these commands by the
request Codex's own TUI makes for each
([`codex-command.ts`](../apps/host/agents/codex/codex-command.ts)):

| Sent from Chat | Request | What Chat shows |
| --- | --- | --- |
| `$skill …`, at the start of the message | `skills/list` for the thread's folder, then `turn/start` with the text and the one enabled skill of that name | the turn, in the conversation |
| `/review`, `/review <instructions>` | `review/start` on the same thread: the uncommitted changes, or the instructions | the review, in the conversation |
| `/rename <name>` | `thread/name/set`, then `thread/read` | the name Codex kept |
| `/goal`, `/goal <objective>`, `/goal pause`, `resume` or `clear` | `thread/goal/get`, `thread/goal/set`, `thread/goal/clear` | the goal and its state |
| `/status` | `thread/read` | state, model, folder, session |
| `/usage` | `account/usage/read`, `account/rateLimits/read` | this conversation's estimate and the limits |
| `/mcp` | `mcpServerStatus/list` | each server, its state and tool count |
| `/skills` | `skills/list` | the enabled skills |
| `/plan` | `thread/settings/update` | nothing: the mode changed |

The catalog lists `/status`, `/usage`, `/mcp` and `/skills`, and gives `/review` a bare form, only
for a pane whose server has named the thread the pane shows.

Every request names that thread, and goes only while it is still the one the pane shows: the
selection, the sender's own check of the pane, the server's loaded threads and the sender's right
to type are asked again right before each request, and the selection once more after its answer.
A skill and a review start a turn through the same `Connection.startTurn` a plain message uses, so
they start only on a thread at rest that waits on no question or approval, and the pane's queue
waits for that turn's end.

That thread is the one the pane shows when the send reaches the PC. A command does not carry the
conversation Chat displayed, as a plain message and `/plan` do (`expected_target`): a send that
names a conversation is refused when it cannot go as data, and these commands are typed instead.

A command ends one of four ways when it does not run. Nothing that changes the thread went (a
refusal from Codex other than a review's, a skill Codex does not list once under that name, a thread
that runs a turn, a goal Codex would ask before replacing): the command is typed as before, under
the same checks of the pane as any typed message. Codex refused a review (`review/start` answers an
error only before the review starts): nothing is typed, and the chat says it was not sent, with
Codex's reason (`agent_refused`). The pane no longer shows the thread it was sent for: nothing is
typed and the chat keeps the text. A request that changes the thread went and its answer was lost:
nothing is typed, and the chat says to check the terminal. A Codex pane with no server of Ovis's
own types every command as before.

These stay typed: `/compact`, because `thread/compact/start` takes a thread id alone and cannot be
made to refuse a turn that started meanwhile; `/new`, `/resume` and `/fork`, because no request
moves the thread the TUI shows; a bare `/rename`, `/goal edit`, `/mcp login` and `/usage daily`,
which the TUI answers on its own screen.

## How Ovis chooses an agent driver

The host resolves the running agent before `AgentController` looks up its
[driver](../apps/host/agents/). Each driver supplies the launch strategy, command
handlers, version and transcript readers, model controls, prompt handling and resume
syntax the agent supports. A custom agent without those capabilities keeps the ordinary
terminal path. [Pane controls](../apps/host/pane-models/) check the live connection or
process when a request arrives. An agent name alone cannot authorize a write.

Claude Code and Antigravity take a model or effort change only as their own typed command
([`typed-model.ts`](../apps/host/pane-models/typed-model.ts)): `/model` with the id or slug their
own list gives, or `/effort` with a level. The line goes through the same write gate as any typed
command ([`type-command.ts`](../apps/host/pane-models/type-command.ts)), only while the agent is
at rest at an empty prompt, and it counts once the agent reports the value back: Claude Code in
its transcript, Antigravity on the status row under its input box. A pick is bound to the
terminal, the process in front of it and the conversation that process shows. When one of them
changed since the list was read, nothing is typed and the picker reads the list again. Where the
report cannot be read, the terminal is the place to pick.

Chat, the CLI and MCP use the [native SDK](native-sessions.md). The browser keeps its
connection for typing and acknowledgements. A script can open a connection for a single
submit. Both use [OvisChannel](../packages/sdk/channel.ts) and the
[same submit frames and receipt rules](../packages/protocol/submit.ts).

In the terminal layer, `InputController` coordinates native writes through the existing
[input ledger](../apps/host/terminal/input-ledger.ts). Raw terminal keys go directly to
the terminal and keep their own receipts. Only a submitted command can take an agent's
data route.

## Where the rows come from

Every agent has a source in [`apps/host/skills/`](../apps/host/skills/), registered in
`AGENT_SOURCES` of [`apps/host/skills/index.ts`](../apps/host/skills/index.ts) and compiled into rows by
[`apps/host/panes/commands.ts`](../apps/host/panes/commands.ts). A source has a static builtin table pinned to one
upstream release (the pin is in the file header), and a scan of the skill and command folders the
agent itself reads. A row is `verified` only when the pane's agent version, read from its own
store by [`apps/host/agents/common/agent-version.ts`](../apps/host/agents/common/agent-version.ts), matches the pin.
[`resolveAgent`](../apps/host/agents/common/pane-context.ts) is the one place that decides a pane's agent and
version.

A native provider ([`apps/host/agents/common/catalog-sources.ts`](../apps/host/agents/common/catalog-sources.ts)) adds the agent's
own answer, marked `native` and verified, and drops the scanned rows of the kinds it `owns`
(commands, skills or both; with no `owns`, the kinds its answer holds). pi owns none: it only
`shadows` the scanned rows with the same trigger and name as one of its rows. A provider never
removes or adds a builtin, and a timeout, an error or no answer leaves the scanned rows. No
provider starts an agent, a daemon or a broker, or installs anything into the agent's
configuration.

A command typed by hand that no row lists still sends, and its outcome ends as `unknown` unless
evidence turns up. The new workspace and new tab dialogs list rows from
`GET /api/agent/commands?agent=&cwd=`, which reads only the static tables and a folder scan, so
those rows are never native and never verified.

## Visibility and terminal fallback

Terminal-only slash commands (interactive TUI pickers, panels, forms or editors with no Chat card
reader) are omitted from the Chat `/` catalog. Typing one by hand still sends it like any other
text. Its outcome ends as `unknown` unless herdr reports the pane waiting for more than two
seconds, which marks it `terminal-required`.

Some listed commands only work with an argument: their row has forms, none of them `bare`
(Claude's `/fast`, Codex's `/review`, Hermes' `/new`, cmd's `/model`). Sent without one, the agent
opens its own picker in the pane, so the send is marked `terminal-required` from the start
([`commandSendFrom`](../apps/host/panes/command-sends.ts)). It still goes to the agent. A send the
agent took as data opened no picker, and is never `terminal-required`.

Chat picks the argument of some commands itself. A row with a `picker` (Antigravity's `/model`
and `/effort`) names a part of the pane's model switch
([`pane-model.ts`](../packages/protocol/pane-model.ts)): its models or its reasoning levels. Sent
without an argument from a pane whose switch has that part to choose, the command is not sent.
Chat opens the switch there, and the pick goes to the agent as the switch sends it. Where the pane
has no switch, and from an app that does not know the field, the command is sent as typed and
ends as before, `terminal-required`. Claude Code's `/model` and `/effort` keep their own dialogs
as cards: those offer a pick for this session only and Ultracode's switch, which the model switch
does not.

Chat opens **Earlier sessions** for a bare `/resume` and never sends it. An app of 0.5.16 or older
(the Android 1.0.13 shell bundles one) still sends it as plain text, because it only caught
`/resume` while the catalog marked it terminal-only. The submit frame is the same as today's, so
the PC goes by what it says: a Chat message (not the terminal's own input line) that is exactly
`/resume`, for an agent whose sessions Ovis lists and whose catalog has the builtin `resume` row.
The PC types nothing, queues nothing and answers it as `terminal-required`, so the agent's
session picker never opens under Chat.

Clicking **Open Terminal** on a `terminal-required` outcome opens a terminal
peek ([`apps/web/src/lib/terminalPeek.ts`](../apps/web/src/lib/terminalPeek.ts)) over the chat, in this browser
only: the lens and the address stay Chat, nothing attaches anew and herdr's focus never moves.

Rows marked `agent-hidden` (hidden in the agent's own menu) and `chatPaletteHidden` are left out of
suggestions only: typed, they still run.

## Outcome states and their evidence

[`apps/host/panes/outcome.ts`](../apps/host/panes/outcome.ts) tracks each command sent from Chat per pane, found in
the text by the per-agent syntax the composer uses
([`packages/protocol/skill-syntax.ts`](../packages/protocol/skill-syntax.ts)). Recording an outcome never delays the
send. Commands show a chip under their bubble ([`apps/web/src/lib/outcomeChip.ts`](../apps/web/src/lib/outcomeChip.ts)).

`result-observed` takes one of these evidence kinds, each tied to this send and seen after it:

- `transcript`: the agent's own record of the command, claimed in send order so two equal sends
  never share one.
- `dialog`: a card answered from Chat, counted only for the send that raised that card.
- `recognized-result`: a reader of kind `result` matched a complete, recorded layout that appeared
  after this send's own echo and was not on screen when it was sent.
- `native`: the agent's own event stream or API answer, including the answer to a command sent as
  data. What that answer said shows under the chip (`result_text`), until the agent's own record of
  the command takes its place.
- `side-store`: reserved for an agent's own side store; nothing produces it.

A screen that changed after the send folds under the chip as an unconfirmed preview, only inside
the send's window. It is never merged into history, never starts another action, and is withheld
from observe-role connections.

A row belongs to the agent session it was sent in (`commandOutcomes` in
[`apps/host/panes/command-sends.ts`](../apps/host/panes/command-sends.ts)); once herdr reports another session, terminal or agent
process in the pane, the row is hidden. Where the session cannot be told apart for sure, the row is
hidden rather than shown with a wrong result.

## Readers

A reader turns a screen into a card. Each agent's readers live in `apps/host/dialogs/<agent>.ts` and
are registered, in a fixed order, by [`apps/host/dialogs/index.ts`](../apps/host/dialogs/index.ts). A
picker reader also has an interaction plan
([`interaction-plan.ts`](../apps/host/dialogs/interaction-plan.ts)): where the cursor is, which keys
move it, how it commits, and when it gives up to the terminal. Running a plan always reads the
screen again before the committing key and refuses when the prompt changed. A step that needs an
editor or native editing ends as `terminal-required` and keeps the draft.

Messages in Chat carry no rewind action: an agent's own `/rewind` runs in the pane's terminal.

## Earlier sessions

`GET /api/sessions/history` lists a folder's earlier sessions from each agent's own store
([`apps/host/panes/session-history.ts`](../apps/host/panes/session-history.ts)) and refuses any path that resolves
outside the store. Resume opens a new tab with the agent's own resume flag, only where that flag is
cited in the code; a row without one has no Resume button.

## Choosing a model

**Settings → Models** saves a default for each agent. **New workspace**, **New tab** and
**New worktree** can override it for one launch. **Default** omits the flag. Resume uses the
agent's resume arguments and leaves these preferences alone.

| Selection | Source | Value sent |
| --- | --- | --- |
| New native session | `GET /api/agents/models` on the selected PC | A launch ID or a manually entered ID, using the agent's own flags |
| Running native session | `GET /api/pane/model` | One listed ID and the binding returned with that list |
| FAP thread | The confirmed harness's `models` and the thread's `config` events | A model or reasoning level through the thread operation the link advertises |

The launch capabilities and flags live in [agentLaunchMode.ts](../apps/web/src/lib/agentLaunchMode.ts).
A driver can supply a launch list with `models` and a separate live control with `model` in
[agent-driver.ts](../apps/host/agents/agent-driver.ts). Keep the two IDs separate when the agent
does. Claude Code accepts an alias at launch and reports the resolved model ID in the transcript.
Antigravity lists model and level combinations at launch and takes a model slug in its live picker.
The [shared picker](../apps/web/src/components/ModelPicker.tsx) shows the full ID when names
collide. A provider filter narrows the list within the current agent. Typing searches the whole
list. An exact ID appears first. Stars are local to this browser, server, PC and agent.

On a keyboard, use **↑** and **↓** to browse, **Shift+Enter** on a model to toggle its star,
and **Enter** to select it. On a wide screen **←** and **→** move between the provider,
model and reasoning columns. Picking a launch model moves focus to its available levels.
In a running session, each choice closes the picker while the agent confirms the change.

A model's reported efforts narrow the launch choices to levels the CLI accepts. If a new pick
doesn't support the previous level, the selector returns to **Default**. DeepSeek Harness stores
an explicit effort for later sessions, including sessions outside Ovis. Claude Code's Ultracode
switch adds `--settings '{"ultracode":true}'` when on. On Windows the bridge passes the path
to a [settings file](../apps/host/agents/claude/claude-settings-file.ts) with that content.
The bridge validates launches using [launch-rules.ts](../packages/protocol/launch-rules.ts).

## Starting an agent with a first message

Codex takes a first message as its own argument after `--`. Every other agent gets it through the
bridge's pending record (`first_message`), sent once when the agent is ready. Only the page that
sent the request types it on its own, while it has the pane attached; otherwise the message is held
until someone sends it now or discards it, and a request that names no page connection gets it
held from the start (`first_message_unattended`). A message bound to one agent is held, not sent,
when another session or process takes the pane or the agent ends first. First messages live in the
bridge's memory, so a restart drops the ones not sent.

## Adding a command form or a reader

To describe a form, add it to the agent's source in `apps/host/skills/<agent>.ts`: the name, its
`match`, and its interaction. A `dialog` form names the reader id that will parse it.

To add a reader:

1. Record the screen at two widths from an isolated session of the pinned version, and save it
   under `apps/host/fixtures/`, usually as `<agent>-<feature>-<version>-<state>-<width>.txt`.
2. Add the reader to `apps/host/dialogs/<agent>.ts`, with an interaction plan if it moves a cursor,
   or `kind: "result"` if it recognizes a finished result. Words the card gets from the bridge
   rather than from the screen go in as `own("…")`, with their English key in
   `packages/protocol/card-text.ts` and translations in `apps/web/src/lib/i18n/composer.*.ts`.
3. Switch the form to `dialog` with that reader's id.
4. Test the reader against its fixtures in the agent's test file.

[`apps/host/catalog.conventions.test.ts`](../apps/host/catalog.conventions.test.ts) enforces the reader
registry, reader tests, version pins and the no-process rule for sources.

## Adding an agent

An agent added to `SUPPORTED_AGENT_KINDS` ([`packages/protocol/supported-agents.ts`](../packages/protocol/supported-agents.ts))
also gets a command source in `AGENT_SOURCES` when Chat lists its commands, its syntax in
[`packages/protocol/skill-syntax.ts`](../packages/protocol/skill-syntax.ts), and a row in the
[Supported agents](guide.md#supported-agents) table.
