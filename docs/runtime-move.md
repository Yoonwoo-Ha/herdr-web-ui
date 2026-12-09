# Moving herdr's session to herdr-core

Settings > About offers "Move everything to herdr-core" on a PC whose Ovis serves herdr's TUI, has
herdr-core, can switch its runtime (Linux and macOS, started by Ovis's launcher) and has no Herdr app
installed (the app arranges a core in a document Ovis never writes). It moves all of herdr's session
or nothing.

On such a PC without herdr-core (Linux and macOS, x64 and arm64), the row reads "Install herdr-core
and move everything" instead. Its button installs the herdr-core pinned in
`server/herdr-core/install.ts` into `~/.local/bin/herdr-core` (with `hc` linked beside it when no
`hc` exists), without sudo, and checks the download against its pinned SHA-256 first. A `herdr-core`
already in `~/.local/bin` is never replaced, and a failed install leaves the folder as it was.
herdr's TUI and its config are not touched. Nothing moves until "Move everything".

## What moves

| herdr | herdr-core |
|---|---|
| Workspaces, tabs, their order and names | the same, as `herdr.space` / `herdr.tab` / `ovis.*` labels and the `ovis-layout` document ([herdr-core-layout.md](herdr-core-layout.md)) |
| Splits and their ratios | the same tree, rebuilt from herdr's `split_<n>_<path>` ids |
| An idle Claude Code whose input box reads empty, its conversation in this PC's stores | ended by Ovis, reopened on that conversation (the commands Earlier sessions uses) |
| An idle Claude Code whose conversation cannot be told | ended by Ovis, started new in the same folder |
| An agent the person ended (the pane still names its conversation) | reopened on that conversation; nothing is typed |
| A shell with nothing running in front | a new shell in the same folder |

Scrollback, programs running in a shell and anything kept only in a process's memory do not move.
One conversation reopens in one pane only.

## What makes it wait

An agent at work, waiting for an answer, or with a message Ovis still holds for it; a shell whose
foreground process is not the shell (or whose processes herdr cannot tell): the move waits and goes
by itself once none is left, until it is cancelled. Any other agent, one with text typed in its
input line, or one Ovis has no exit command for, waits for the person to end it: Ovis cannot read
those input lines, and its exit command, sent as a message, would send what is typed there. Once
the person ends it, its conversation reopens on herdr-core.

While it waits, the dialog lets the person end a shell's command: **End** sends Ctrl+C, **Force
end** sends SIGTERM to the pane's foreground process group, and **End all and move now** sends
Ctrl+C to every running command it listed once the person confirms. A command that ignores Ctrl+C
keeps the move waiting; Force end is offered for it 3 s after its Ctrl+C. A pane running this Ovis server is refused.
Force end is not atomic: a process group has no pidfd, so between the last look and the kill the
group could end and its id be reused. It signals nothing when this PC cannot see that group in
front of the shell's terminal (`not_local`, such as Ovis and herdr in different pid namespaces).

Agents are never ended from the wait: their row opens the agent's pane, where the person ends it.

## How it runs

1. Each agent Ovis ends is sent its own exit command (`/exit`, through herdr's agent.prompt) only
   while herdr still says it is idle and its input box reads empty, and must be gone within 10 s. If it takes work instead, nothing
   more is typed into it and the move rolls back.
2. Everything is built on herdr-core through an adapter of the move's own, on a socket in the state
   folder, while the server still serves herdr. Every terminal it starts carries `ovis.move=<id>`.
3. The agents start there; then the runtime switches to herdr-core.

herdr is never closed or changed. On any failure before the switch is taken, every terminal labeled
with the move is ended, then each agent ended in herdr starts again in its own pane on its own
conversation, unless the pane has an agent again or the conversation runs elsewhere (the result
names those). Each step is written to `runtime-move-<port>.json` in the state folder before it is
taken; a server that stops mid-move leaves the move `interrupted`, and nothing is retried by itself.

To go back after a move, switch the runtime to herdr in Settings: herdr's workspaces, tabs and
shells are where they were, but the agents the move ended there stay ended (their conversations
run on herdr-core); end those on herdr-core first, then reopen them in herdr from Earlier sessions.

## One move at a time

Two Ovis servers can serve one herdr session: the PC's own and a connection server's bridge, say. Only one
moves it at a time: each takes an `flock(2)` lock on `runtime-move.lock` in the folder of that session's
socket (`server/runtime-move-lock.ts`), and a second server is refused (409 `already_moving`) while the
holder lives. Where the lock cannot be taken safely, no move starts (409 `move_lock_unsafe`). The server
also listens on `runtime-move.sock`, the lock of the previous Ovis version, so such a server sees the move;
two servers of that version can still race to remove a dead holder's socket file, so the guarantee holds
once every Ovis on the PC runs this version. Moves run on Linux and macOS only.

## On another PC

A PC connected over SSH or through the relay is moved from the PC in front of you, with the same
plan, wait and stops; this server forwards that PC's own `/api/runtime/move` routes under
`/api/machines/:id/`. Only the owner may move another PC, from this PC, with the app's token, through
the owner's Tailscale login, or from a device paired to drive: the plan names every pane's folder and
conversation. An open LAN visitor, a Portal visitor and a device that only watches are refused.

**Move all PCs** starts each listed PC's move at once from the plans the person previewed. A PC whose
answer never came may still have started: look at its move status before trying again.

A PC whose Ovis is too old for these routes is answered 409 `pc_update_required`: update Ovis on that
PC first.
