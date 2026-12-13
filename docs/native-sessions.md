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
