# ovis-acp-keeper

Holds one ACP agent for any number of clients. People see such a session in Ovis (chat and
cards); an agent a person opens runs as its real TUI instead. The keeper starts the agent on pipes
and is its only ACP client: it sends `initialize` and `session/new` (or `session/load`) itself,
so the session is open before any client attaches. The Ovis server starts one for each agent it drives over ACP
(`server/acp/children.ts`): in a herdr-core terminal of the PC, under the terminal of the pane that started it when
there is one, with ROOT at `<state>/acp/<id>`, and it is that keeper's ACP client. A keeper outlives an Ovis restart,
and the next start attaches to it again.

```
ovis-acp-keeper ROOT [--cwd DIR] [--name NAME] [--resume 'CMD {session}' | '["CMD","{session}"]']
                [--session-meta JSON] [--mcp-servers ARRAY] [--config-options ARRAY] [--announce-subagents]
                [--ask-every-time] [--question-forms] [--load SESSION] [--headless] -- AGENT [ARGS...]
```

`--config-options` goes on `session/new` as its `configOptions` (`[{"configId":"mode","value":"default"}]`):
an agent that takes them applies them before it answers, so the session never runs in another mode first.
`--question-forms` offers the agent form elicitation (`elicitation/create`), for questions of the current session only.

ROOT is a directory private to the user (0700). The keeper keeps there:

| File | What |
|---|---|
| `archive.jsonl` | every JSON-RPC line in either direction and the keeper's own `_keeper/*` notes, one numbered row each: `{"seq","dir","ts","raw"}` with `dir` `to-agent`, `from-agent`, `keeper` or `to-client` (those also carry `"client"`) |
| `acp.sock` | clients connect here (on Windows `acp.pipe` names the pipe) |
| `keeper.lock` | held while a keeper runs; a second keeper in the same ROOT exits with `another keeper is running in ROOT` |
| `process.json` | the keeper's pid, the ACP agent's or the real TUI's, and their systemd scope |
| `agent.stderr` | the agent's stderr, appended across restarts |

A client sends `{"replay":N}` and gets rows N.. from the file, a
`{"through":seq,"pid":pid,"client":conn}` watermark, then live rows. Every client sees every row:
`acp.sock` is one shared log for the user's own clients (ROOT is private to the user), not a
per-client channel.

A client's requests reach the agent under an id of the keeper's own, and the answer comes back as
a `to-client` row addressed to that `client`, with the client's own id. A client reads the rows
addressed to its number, so clients that count ids alike never take each other's answers. Client
numbers and every id the keeper makes up count on across restarts in the same ROOT, so no row of
an earlier run looks like this run's. A client reusing an id still in flight gets error -32600. Once
the agent has exited, every request still waiting for it, and every new one, gets error -32603.

Every agent request is archived under a keeper id (`agent-N`), including `fs/*` and
`terminal/*` requests the keeper answers itself. An answer meant for one
approval therefore never resolves a later one the agent asks under the same id. The request waits
for the first answer from any client; the pane never answers one. That answer alone goes to the agent, under the
agent's own id. An answer to a permission request that is no outcome, or that selects an option the
agent did not offer, is dropped with a note, and the request stays pending.

## The pane and the real TUI

Without `--headless` and on a terminal (a herdr-core pane), the keeper shows one status line:
`ACP로 실행 중 · <agent> · 모델 … · 모드 …`, a running turn, how many approvals wait (answered in
Ovis), how many clients are attached, `F4: 진짜 TUI로 열기 · Ctrl+Q: 닫기`, and the last notice.
F4 and Ctrl+Q, without other modifiers, are the only keys it acts on; every other key is dropped.

F4, or a client's `_keeper/open_terminal` request, hands the pane to the agent's real TUI on the
same conversation, once the turn is over and nothing waits (otherwise `_keeper/switch_refused`
with the reason). The keeper ends the ACP agent and runs the resume command (`--resume`, or a
default for gjc, agy, claude, codex, hermes and opencode) as the terminal's foreground job. Client
requests in the meantime get an error: one conversation is never driven by ACP and a live TUI at
once. When the TUI exits, the keeper starts the ACP agent again and loads the same session; if it
cannot (or the agent does not offer `loadSession`), `acp` `failed` says why, no other conversation
takes its place, and F4 can still reopen it in the TUI. The
rows between `acp` `start` and `acp` `ready` replay the whole conversation, turns made in the TUI
included, and a client that rebuilds a transcript replaces it with them. `_keeper/mode` notes mark
each step: `terminal` `start`/`ready`/`failed`, then `acp` `start`/`ready`/`failed`. Switching needs
job control (the pane's terminal), so a keeper on Windows does not switch.

## Client requests

Besides ACP requests for the agent, a client may send the keeper these:

| Request | What it does |
|---|---|
| `_keeper/open_terminal` | hands the pane to the agent's real TUI (above); answers `{"accepted":true,"argv":[…]}` or an error with the reason |
| `_keeper/hold` (`sessionId`) | a person takes the session: cancels its running turn and its waiting approvals, and answers `{"generation":N}` |
| `_keeper/release` (`sessionId`, `generation`) | ends that hold; an error `hold changed` when another hold took its place |
| `_keeper/tool_prompt` (`sessionId`, `prompt`; `expectedMode` beside `params`) | an agent's prompt from an Ovis tool, sent on as `session/prompt` only while nothing holds the session, no turn or decision waits, and the agent's mode is `expectedMode` with allow-all off (`_keeper/no-modes` matches an agent that
reports no mode, such as Prime Agent); otherwise an error (`held by a person`, `a turn or decision is already pending`, `permission ceiling not proven`) |
| `_keeper/tool_check` (`sessionId`, `expectedMode`) | answers `true` when ACP has the conversation, `sessionId` is its session and the mode matches as for `_keeper/tool_prompt`; it does not check a hold or a pending turn |
| `_keeper/tool_stop` | cancels every waiting approval and question, answers `{"stopping":true}`, and the keeper ends with its agent; refused while the session is held or the real TUI has the pane |

## Notes in the archive

| Note | When |
|---|---|
| `_keeper/ready`, `_keeper/session`, `_keeper/agent_exit` | start, session opened or loaded, agent ended |
| `_keeper/mode`, `_keeper/switch_refused`, `_keeper/tui_continued` | the steps of a switch to the real TUI and back; a switch that was not allowed; a TUI stopped with Ctrl+Z that was let go on |
| `_keeper/selections` | the session's mode, model and allow-all after a change |
| `_keeper/hold_changed` | a hold's `generation` began, or `null` when it ended |
| `_keeper/delivered` | a client's request (`client`, `id`) was written to the agent |
| `_keeper/resolved`, `_keeper/dropped` | the answer that went to the agent and who sent it; a later answer that did not (`answering`: another client's answer is still on its way to the agent) |
| `_keeper/auto_answered` | the agent asked for `fs/*` or `terminal/*`, which the keeper does not offer |
| `_keeper/client` | a client connected, with its number |
| `_keeper/rejected` | a client reused an id it still has in flight, or sent a request while the real TUI had the pane |
| `_keeper/oversize` | a line longer than 64 MiB was dropped (`dir`, `bytes`, `id`); a request among them is answered with an error so nobody waits for it (unless its id is longer than 64 KiB: then the note has no id) |
| `_keeper/expired` | an approval the agent that asked it can no longer receive, or one without a recorded delivery after restart |

## Ending and starting again

The agent leads its own process group. When the keeper ends (SIGTERM, SIGINT, SIGHUP, Ctrl+Q in
the pane, or the agent exiting with `--headless`) it ends the group and, where the user's systemd is
reachable, the agent's transient scope (`acp-keeper-<hash>.scope`, named after ROOT), which holds the
helpers that leave the group. On Linux the agent also dies with a keeper killed outright
(`PR_SET_PDEATHSIG`).

Started again in the same ROOT, the keeper numbers on from the last whole row (a row cut short is
dropped), notes `_keeper/expired` for each approval nobody answered, and loads the last session it
noted, unless `--load` names another one. When the agent cannot load the noted session it gets a
new one; when it cannot load the one `--load` names, the status line says so and there is no session.
Nothing restarts a keeper by itself. A keeper that cannot write its archive (a full disk) stops
at once and takes the agent with it, rather than going on without a record; the row it was writing
is dropped on the next start.

## Checks

```bash
cargo test --manifest-path crates/acp-keeper/Cargo.toml
```

The tests in `tests/keeper.rs` run the keeper against `examples/fake_agent.rs`, a scripted agent,
and need Linux; `tests/pane.rs` runs it on a pseudo-terminal of its own, switches to a stand-in TUI
and back, and checks that keys in the pane never answer an approval. The ones about helpers that leave the process group need a user systemd and are
skipped, with a line saying so, without one. macOS and Windows build (`cargo check --target
aarch64-apple-darwin`, `--target x86_64-pc-windows-gnu`): on macOS the process group is all the
keeper ends, on Windows only the agent itself.
