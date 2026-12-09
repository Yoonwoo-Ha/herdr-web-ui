# Agent commands in Chat

How the chat lists an agent's `/` commands and skills, sends them, and says what became of them.
It covers every agent the bridge knows (Claude Code, Codex, OpenCode, pi, omp, OmO, gjc, Hermes,
Grok, Antigravity, Devin CLI, Command Code, GitHub Copilot CLI and Letta Code) and is written for
people who change that code.
For what a user sees, read the [user guide](guide.md#features).

## The three contracts

Everything here rests on three rules. A change that breaks one of them is a bug, whatever it fixes.

1. **The catalog describes forms, not just names.** Each row of `GET /api/pane/commands`
   ([`SlashCommand`](../shared/protocol.ts)) says how each typed form behaves: bare, with a given
   subcommand, or with any other argument. A form needs nothing (`none`), opens a dialog a reader
   knows (`dialog`, naming the reader), only works in the terminal (`terminal`), or is not known
   (`unknown`).
2. **A command goes as data where the agent takes it as data, and is typed everywhere else.**
   Where the pane's own agent session has an API route for a command, and the bridge reaches that
   session, Chat sends the command there ([Commands sent as data](#commands-sent-as-data)).
   Everything else is typed into the pane exactly as the user would, through the same submit path
   as any message. A request that reached nothing (no verified session, no connection, a refusal
   before anything ran) falls back to typing; one that may have reached the agent is never typed
   as well, so a command never runs twice. The same holds for a plain message Ovis hands to a
   Codex app server it started ([`server/approvals/codex.ts`](../server/approvals/codex.ts)).
3. **An outcome changes only on evidence tied to that send.** Sending a command records
   `accepted` and nothing more. A later state needs evidence that belongs to this send, listed
   under [Outcome states](#outcome-states-and-their-evidence). A screen that changed, an idle agent
   or a timer proves nothing.

## Commands sent as data

[`server/command-data-send.ts`](../server/command-data-send.ts) decides, per send, whether a
command has a data route (`commandDataRoute`) and sends it (`sendCommandAsData`); the composer
types it otherwise. Only a send that is exactly one command, with no `@skill`, is routed. A 4xx
answer or a connection that never opened types the command; no answer after the connection opened
(`timeout`) or a 5xx (`command_failed`) is never typed again, and the chat keeps the text. A model
or agent picked in OpenCode's terminal but not yet sent there is not used by a routed command,
where the TUI's own Enter would commit it first.

## Where the rows come from

Every agent has a source in [`server/skills/`](../server/skills/), registered in
`AGENT_SOURCES` of [`server/skills/index.ts`](../server/skills/index.ts) and compiled into rows by
[`server/commands.ts`](../server/commands.ts). A source has a static builtin table pinned to one
upstream release (the pin is in the file header), and a scan of the skill and command folders the
agent itself reads. A row is `verified` only when the pane's agent version, read from its own
store by [`server/agent-version.ts`](../server/agent-version.ts), matches the pin.
[`resolveAgent`](../server/pane-context.ts) is the one place that decides a pane's agent and
version.

A native provider ([`server/catalog-sources.ts`](../server/catalog-sources.ts)) adds the agent's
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

## The terminal group

A typed form that leaves a screen waiting for a key (a picker, panel, form, confirmation, prompt
or editor) that no reader turns into a card is `terminal`. The form decides, so Claude Code's bare
`/fast` is a terminal command while `/fast off` is an ordinary send. A command that prints and
returns to the agent's input stays an ordinary send. Check a new row by sending it in an isolated
session of the pinned version; for a command that signs in, buys, uploads or installs, read its
definition instead (Claude Code's `/ide` installs the editor extension on the PC, and agy updates
its own binary when it starts).

Terminal rows are listed apart in the composer ([`src/lib/compose.ts`](../src/lib/compose.ts)).
Once a send of one is accepted, a terminal peek ([`src/lib/terminalPeek.ts`](../src/lib/terminalPeek.ts))
shows the pane's own terminal over the chat, in this browser only: the lens and the address stay
Chat, nothing attaches anew and herdr's focus never moves. Automatic queued delivery never opens a
peek. View-only devices never send or peek. The peek ends by hand, or by itself for the commands
`terminalPeek.ts` lists: Claude Code's from the `local_command` answer it writes when a panel
closes, the other agents' when their empty input row is back
([`src/lib/inputRow.ts`](../src/lib/inputRow.ts)). Its head says the chat may come back, never that
it will.

A peek ended while its command's screen is still open leaves the next message to be typed into
that screen. Where the agent has a recognizer and it read the empty input row as the peek began
(`inputRowSeen`), the composer then says the screen is still open,
with **Show terminal**; Send keeps the message, with **Send anyway** to send it once, and quick
replies and a queued message's **Send now** are held the same way. Messages the PC delivers by
itself at the end of a turn are not held. Nothing is typed to close the screen.

Rows marked `agent-hidden` (hidden in the agent's own menu) and `chatPaletteHidden` are left out of
suggestions only: typed, they still run.

## Outcome states and their evidence

[`server/outcome.ts`](../server/outcome.ts) tracks each command sent from Chat per pane, found in
the text by the per-agent syntax the composer uses
([`shared/skill-syntax.ts`](../shared/skill-syntax.ts)). Recording an outcome never delays the
send. Ordinary commands show a chip under their bubble
([`src/lib/outcomeChip.ts`](../src/lib/outcomeChip.ts)); terminal-only commands show one quiet
**Ran in terminal** row instead.

`result-observed` takes one of these evidence kinds, each tied to this send and seen after it:

- `transcript`: the agent's own record of the command, claimed in send order so two equal sends
  never share one.
- `dialog`: a card answered from Chat, counted only for the send that raised that card.
- `recognized-result`: a reader of kind `result` matched a complete, recorded layout that appeared
  after this send's own echo and was not on screen when it was sent.
- `native`: the agent's own event stream or API answer, including the answer to a command sent as
  data.
- `side-store`: reserved for an agent's own side store; nothing produces it.

A screen that changed after the send folds under the chip as an unconfirmed preview, only inside
the send's window. It is never merged into history, never starts another action, and is withheld
from observe-role connections.

A row belongs to the agent session it was sent in (`commandOutcomes` in
[`server/prompt.ts`](../server/prompt.ts)); once herdr reports another session, terminal or agent
process in the pane, the row is hidden. Where the session cannot be told apart for sure, the row is
hidden rather than shown with a wrong result.

## Readers

A reader turns a screen into a card. Each agent's readers live in `server/dialogs/<agent>.ts` and
are registered, in a fixed order, by [`server/dialogs/index.ts`](../server/dialogs/index.ts). A
picker reader also has an interaction plan
([`interaction-plan.ts`](../server/dialogs/interaction-plan.ts)): where the cursor is, which keys
move it, how it commits, and when it gives up to the terminal. Running a plan always reads the
screen again before the committing key and refuses when the prompt changed. A step that needs an
editor or native editing ends as `terminal-required` and keeps the draft.

Messages in Chat carry no rewind action: an agent's own `/rewind` runs in the pane's terminal.

## Earlier sessions

`GET /api/sessions/history` lists a folder's earlier sessions from each agent's own store
([`server/session-history.ts`](../server/session-history.ts)) and refuses any path that resolves
outside the store. Resume opens a new tab with the agent's own resume flag, only where that flag is
cited in the code; a row without one has no Resume button.

## Starting an agent with a first message

New workspace and New tab pass a model and an effort only where the agent's launch takes them
(Claude Code and Codex); every other agent starts with its own configuration. Claude Code's
Ultracode switch adds `--settings '{"ultracode":true}'` when on and nothing when off; on a Windows PC
the same text goes as the path of a file holding it
([`claude-settings-file.ts`](../server/claude-settings-file.ts)). A resumed session starts with the
agent's resume flag alone. The bridge checks launch arguments by the dialog's rules in
`shared/launch-rules.ts`.

Codex takes a first message as its own argument after `--`. Every other agent gets it through the
bridge's pending record (`first_message`), sent once when the agent is ready. Only the page that
sent the request types it on its own, while it has the pane attached; otherwise the message is held
until someone sends it now or discards it, and a request that names no page connection gets it
held from the start (`first_message_unattended`). A message bound to one agent is held, not sent,
when another session or process takes the pane or the agent ends first. First messages live in the
bridge's memory, so a restart drops the ones not sent.

## Adding a command form or a reader

To describe a form, add it to the agent's source in `server/skills/<agent>.ts`: the name, its
`match`, and its interaction. A `dialog` form names the reader id that will parse it.

To add a reader:

1. Record the screen at two widths from an isolated session of the pinned version, and save it
   under `server/fixtures/`, usually as `<agent>-<feature>-<version>-<state>-<width>.txt`.
2. Add the reader to `server/dialogs/<agent>.ts`, with an interaction plan if it moves a cursor,
   or `kind: "result"` if it recognizes a finished result. Words the card gets from the bridge
   rather than from the screen go in as `own("…")`, with their English key in
   `shared/card-text.ts` and translations in `src/lib/i18n/composer.*.ts`.
3. Switch the form to `dialog` with that reader's id.
4. Test the reader against its fixtures in the agent's test file.

[`server/catalog.conventions.test.ts`](../server/catalog.conventions.test.ts) enforces the reader
registry, reader tests, version pins and the no-process rule for sources.

## Adding an agent

An agent added to `SUPPORTED_AGENT_KINDS` ([`shared/supported-agents.ts`](../shared/supported-agents.ts))
also gets a command source in `AGENT_SOURCES` when Chat lists its commands, its syntax in
[`shared/skill-syntax.ts`](../shared/skill-syntax.ts), and a row in the
[Supported agents](guide.md#supported-agents) table.
