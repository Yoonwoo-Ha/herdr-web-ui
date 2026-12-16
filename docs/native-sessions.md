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

## Where FAP fits

The native SDK and the web app's session client work without the FAP runtime.
`client.agents` addresses FAP threads. The optional [FAP adapter](../packages/sdk/fap.ts)
offers native operations under `ovis_session_*` and delegates standard thread calls to the
FAP link. A thread ID and a live pane ID have independent lifetimes.
