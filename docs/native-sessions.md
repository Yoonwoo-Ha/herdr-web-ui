# How Ovis controls a live session

Chat and Terminal are two views of one pane. Switching views keeps the agent running in
the same terminal. The host reads the agent's conversation for Chat and streams the PTY
for Terminal. Herdr or herdr-core owns the PTY, scrollback and running agent.

```text
Web, desktop and mobile UI       ovis sdk, ovis mcp       Scripts
          │                              │                   │
    createHostClient                createSurface     createNativeClient
          └──────────────────────────────┴───────────────────┘
                       Ovis SDK · HTTP and OvisChannel
                                      │
                           Ovis host on the entry PC
                        permissions and machine routing
                                      │
                           Host on the selected PC
                         ├─ SessionManager
                         ├─ AgentController → agentDriver
                         └─ InputController → InputLedger
                                      │
                            herdr or herdr-core
```

The entry PC can also be the selected PC. When a client selects another machine, the
entry host routes requests and sockets to that PC. The host with the pane checks the live
agent and executes the operation.

[Native task delegation](decisions/0012-native-agent-tasks.md) uses the same terminal and
conversation checks as Chat. The host opens a visible tab for `tasks.start` or verifies
the selected worker for `tasks.assign`. Both use the existing delegation queue.
Ovis records the request key, delivery state and worker report. After a host restart,
a task with unconfirmed delivery stays unknown until the person checks Terminal.
The multiplexer keeps the terminal running independently of this journal.

See [How Ovis checks agent status](agent-status.md) for the difference between a reported
turn, a display badge, an alert and a delivery check.

## Terminal first

The [launch policy](decisions/0011-terminal-first.md) applies when starting an agent,
reopening a saved session and recovering from a runtime move. The terminal must still
accept input and render output if a transcript lookup fails or takes a long time.

For example, `codex resume A` requests A at startup. The user can then open B with
`/resume` while the process still has A on its command line. A shared daemon can hold
both transcripts, and two conversations can show the same prompt and answer.
Chat can use a unique screen match for display. A targeted send or approval needs
its own current selection or prompt check. If that check fails, Ovis holds the
action and leaves direct terminal input available.

You can send ordinary Chat messages to a Codex you started in a shell. If the
reported session changes or Codex clears its recovery report while a message
waits, Ovis holds that message. Check the conversation in Terminal before
sending again. A recovery report alone cannot authorize a targeted send.

When you reconnect during a streamed Codex reply, Chat checks the saved
conversation before showing a fragment that may be missing its beginning.
Late fragments from a replaced reply cannot overwrite the current reply.

If Codex splits a question across pages, Chat can show all the text and offer
the choices when it matches the page to a single live request on the pane's
private Codex app server. Use Terminal for notes, free text, or a question
that Chat cannot verify. The [private server](sdk-sessions.md#follow-codex-in-an-interactive-shell)
is optional. On Codex 0.179.0, a retry outside the sandbox gets a separate
approval even when the command stays the same.

Local Codex owns its OSC 7577 recovery reports. On a local herdr-core connection,
Ovis can see a report in live terminal output. A late connection can miss it.
[herdr-core #647](https://github.com/herdrdev/herdr-core/issues/647) tracks a way
to query the current report. With `--remote`, Codex disables its reporter and
Ovis can report a verified conversation for recovery.

Chat treats the live report as an unverified hint. If ordinary lookup fails on
herdr or herdr-core, Chat checks the foreground process and its store. It compares
the live screen with the loaded conversations. The latest prompt and reply must
agree, or a working pane must show a question saved in a unique running turn.
This also works for a late connection or a launch that never reports. An explicit
clear invalidates the previous report. It cannot select a different thread.

On Linux and macOS, Ovis [adds the thread ID](sdk-sessions.md#identify-a-local-codex-conversation)
once to the built-in Codex status line on a local launch or resume. Passing the item
with `-c` would change Codex's choice of daemon. Chat can match a complete `thread-id`
or a recent Ovis marker in the live footer.
The marker is a short hash of a thread ID and a three-second time window. The reader
checks the current and previous windows against loaded threads in the foreground
process's store. This requires no mapping file.

With a status ID or marker, Chat checks names and folders in batches of 32 across
all loaded threads. A conflicting name in any batch rules out the match. When
Chat has only the visible text to compare, it still stops above 32 loaded threads
because an omitted conversation could show the same exchange. A display match
never sets the selection token used for actions.

During `/side` the recovery report can still name the parent. Chat checks which
editor has focus, matches the columns independently and verifies the side thread's
link to its parent. The side page starts after the inherited history.

When the host cannot identify a Codex conversation, Chat reads the pane's recent
terminal output. It displays recognizable questions and replies as plain text while
the host keeps looking for the saved conversation. These messages carry no thread
ID and cannot select a target for a send, approval or command.

A user who can control the pane can also request a loaded thread by its exact ID.
This opens a separate read-only view. The host checks the process, store and file
again before returning saved messages.

Existing [agent adapters](../apps/host/agents/agent-driver.ts) can add hooks to a
supported launch. Claude Code uses a temporary settings file, Copilot loads a plugin,
and OmO and omp load extensions. Two integrations also affect how commands wait for
approval. The pi extension asks before running shell commands unless the user disables
pi approvals. Command Code can wait for a reply from a connected Chat client.
Review these behaviors separately when changing an adapter so terminal users keep
their approval choices.

## After a restart

A reboot, or herdr's or herdr-core's server going down, ends every agent. herdr and
herdr-core bring each pane back with a shell in its folder, and resume the agents they
can themselves (herdr's `resume_agents_on_restore`, herdr-core's OSC 7577 reports). Ovis
leaves those panes alone. Nothing is offered until 5 seconds after the restart is found,
and only for panes still in the same folder with no agent in them.

While the runtime runs, the host records the agents in this PC's panes every 10 seconds:
kind and folder. The record is `stopped-sessions-<hash>.json` in the state folder, one
per runtime socket, so it outlives the server. When the host finds the runtime under a new
`herdr_lifetime`, these agents are the restart's:

- the agents of the last record;
- those that ended at most 30 seconds before it;
- any agent an earlier restart left offered without an answer, for up to a week.

The app shows one line, "N agent sessions were stopped by the restart", with **Restore
all**, **Choose…** and **Not now**. Each such pane also shows **Restore** over its
terminal, with when the agent was last seen running. Nothing starts until the person
presses one.

A restore starts the agent new, the same harness through the same launch Ovis uses for
it, in its own pane and folder. Options typed by hand when it was first started are not
carried over.

Ovis never resumes a conversation on its own. No reading of a running agent tells for
sure which conversation it showed the moment the runtime stopped: a `/clear`, `/resume`
or a crash between two looks, or a record the agent removes as it exits, would make a
guess wrong. **Earlier sessions…** beside each offer opens the picker for that pane's
folder, where the person picks the conversation to reopen, and the picker checks it as it
checks any resume.

Before each start the host checks again that the pane's shell is in front, in that
folder, under the same runtime. Where the runtime cannot say what is in front of the shell
(Windows), nothing is started and the pane says to start the agent from its terminal.

Each pane is answered once for every Ovis server of the runtime. A claim file in
`ovis-stopped-sessions/` beside the runtime's socket is made before anything is typed, so
a pane one server restored or set aside is offered by none. On Windows a named pipe has no
folder, so the claims are kept in the state folder and only servers sharing it agree.
Claims older than a week are removed. A server that stops between the claim and the start
leaves the pane answered, so it is not offered again; start the agent from its terminal. A
start refused before anything was typed is offered again. Any other failure,
`agent_start_failed` included, is not: herdr-core answers it after typing the line when the
agent is slow to come up.

## How a message reaches the agent

1. The [web client](../apps/web/src/lib/host.ts) gives `createHostClient` from
   [`@ovis/sdk/host`](../packages/sdk/host.ts) the page's current transport and localized
   error messages. The [CLI and MCP](../packages/sdk/surface.ts) share a tool registry.
   Scripts can call [the native client](../packages/sdk/core.ts) directly.
2. [OvisChannel](../packages/sdk/channel.ts) orders socket events. The browser maintains
   a connection for attachments, typing and receipts. A one-shot SDK send attaches
   without resizing the terminal and waits for the matching [receipt](../packages/protocol/submit.ts).
3. `PermissionManager` determines the caller's rights. [MachineManager](../apps/host/services/machines/machines.ts)
   maintains the roster and connections to other PCs. The host resolves the selected PC
   for both HTTP requests and terminal sockets.
4. In the [host core](../apps/host/core/), `SessionManager` tracks the runtime lifetime
   and coordinates pane creation, moves and closure. A passive roster read leaves the
   input queue untouched. A delivery read checks the agent at the time of the write.
5. `AgentController` handles agent operations such as launch, conversation reads, command
   discovery, model changes and prompt answers. The [agent driver](../apps/host/agents/)
   supplies the operations the running agent supports. For example, an idle Codex can
   receive a turn as data on its verified thread.
6. The [terminal layer](../apps/host/terminal/) provides `InputController` as the common
   entry point for native writes. It uses the existing [input ledger](../apps/host/terminal/input-ledger.ts)
   and typing leases to order writes to the pane. Raw terminal input, including Ctrl+C,
   keeps its own input receipts and bypasses agent command routing.

## What can change while a client waits

| What the client holds | What the host checks |
| --- | --- |
| Machine and pane ID | The current occupant, which can change when a tab moves or a process exits |
| A session `target` from the roster | The runtime, terminal and reported conversation after input admission |
| A model `binding` | The live control and whether the agent still offers the selection |
| A prompt ID | The question on screen when the answer arrives |
| A saved conversation ID | The agent's history and resume rules, including Claude's source store |

By default, a send follows the pane's current agent. To keep a confirmed selection
across a delay, first check that the host advertises `session-target`. Put the original
[session binding](../packages/protocol/live-session.ts) in `expected_target` on an
immediate, agent-only [`submit` frame](../packages/protocol/socket-frames.ts).
An unconfirmed session has no binding. If the host cannot address the selected
conversation directly, stop and report the limitation. Never retry automatically
without the binding.

When a model picker receives a `binding` from `GET /api/pane/model`, it sends that value
back with the chosen model or effort. A host that supplies bindings rejects a stale
selection with HTTP 409. Older hosts can omit the field.

The [web client](../apps/web/src/lib/liveSessions.ts) tracks the runtime, terminal and
reported conversation for each pane. Commands also depend on the working directory.
During a move, a pushed roster can change the command list immediately. Chat waits for
a roster read started after the move before it prefetches that pane's conversation.
