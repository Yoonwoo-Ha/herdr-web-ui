# Moving herdr's session to herdr-core

The current runtime differences and migration warnings are tracked in
[the runtime capability matrix](runtime-capability-matrix.md).

In Settings > Runtime, the herdr-core row's button reads "Move…" on a PC whose Ovis serves herdr's
TUI, has herdr-core 0.1.23 or newer, can switch its runtime (Linux and macOS, started by Ovis's launcher) and has no
Herdr app installed (the app arranges a core in a document Ovis never writes). It opens "Move
everything to herdr-core", which moves all of herdr's session or nothing. The plan there also offers
"Switch the view only, without moving": the plain runtime switch, which leaves the work in herdr.
Where no move is offered but the runtime can still switch, the row offers that plain switch as "Use this".
The row has no button when the runtime cannot switch (`OVIS_RUNTIME` in the server's environment, the
desktop app, a server not started by the launcher) or when herdr-core is already in use.

On such a PC without herdr-core (Linux and macOS, x64 and arm64), the herdr-core row's button reads
"Install and move…" instead. It installs the herdr-core pinned in
`apps/host/herdr-core/install.ts` into `~/.local/bin/herdr-core` (with `hc` linked beside it when no
`hc` exists), without sudo, and checks the download against its pinned SHA-256 first. A `herdr-core`
already in `~/.local/bin` is never replaced, and a failed install leaves the folder as it was.
herdr's TUI and its config are not touched. Nothing moves until "Move everything".

## What moves

| herdr | herdr-core |
|---|---|
| Workspaces, tabs, their order and names | the same, as `herdr.space` / `herdr.tab` / `ovis.*` labels and the `ovis-layout` document ([herdr-core-layout.md](herdr-core-layout.md)) |
| Splits and their ratios | the same tree, rebuilt from herdr's `split_<n>_<path>` ids |
| An idle Claude Code whose input box reads empty, its conversation in this PC's stores | ended by Ovis, reopened on that conversation (the commands Earlier sessions uses) |
| Claude Code or Codex with a missing conversation or a process that cannot confirm it | left running for you to check in Terminal |
| A running agent with a reported conversation Ovis cannot reopen | left running until you resolve it in herdr |
| An idle Agy or OmO with an empty input box and a verified conversation in this PC's history | reopened on that conversation after the move checks that the new process holds it |
| A new Agy or OmO with an empty input box and no saved conversation | started fresh in the same folder |
| An agent the person ended (the pane still names its conversation) | reopened on that conversation; nothing is typed |
| A shell with nothing running in front | a new shell in the same folder |

Scrollback, programs running in a shell and anything kept only in a process's memory do not move.
One conversation reopens in one pane only. If the folder is gone, the preview marks the home
directory. The one-time suggestion and Settings show the same pane plan. When installation
is needed you can inspect the plan after installing and cancel before anything moves.
If an agent will start a new conversation, check the acknowledgement in the preview to proceed.
It clears when the plan changes. For Claude Code and Codex the move also checks the foreground
process again before sending an exit command.

## What makes it wait

Ovis waits for running commands, active turns, unanswered questions and queued messages.
For Agy and OmO, it also checks the agent's own records for background work. If Ovis cannot
verify the current conversation, its tasks or the input box, it leaves the agent open.
Save or clear any draft before trying again. If you end an agent yourself, Ovis can reopen its
conversation only if herdr still reports it and **Earlier sessions** can find it.

While it waits, the dialog lets the person end a shell's command: **End** sends Ctrl+C, **Force
end** sends SIGTERM to the pane's foreground process group, and **End all and move now** sends
Ctrl+C to every running command it listed once the person confirms. A command that ignores Ctrl+C
keeps the move waiting; Force end is offered for it 3 s after its Ctrl+C. A pane running this Ovis server is refused.
Force end is not atomic: a process group has no pidfd, so between the last look and the kill the
group could end and its id be reused. It signals nothing when this PC cannot see that group in
front of the shell's terminal (`not_local`, such as Ovis and herdr in different pid namespaces).

Agents are never ended from the wait: their row opens the agent's pane, where the person ends it.

If a waiting pane changes to another terminal or conversation, or would start a new conversation,
Ovis stops and asks you to review the changed plan. A shell or conversation that you closed
yourself can leave a shell with no conversation to reopen. Check the preview in that case.

## How it runs

1. Ovis checks the input box and the agent again before sending the exit command. It asks herdr
   to send `/exit` to Claude Code or Agy. For OmO it types `/quit` and checks the command and
   session again before pressing Enter. If the agent takes work or stays open for more than
   10 seconds, the move rolls back.
2. Everything is built on herdr-core through an adapter of the move's own, on a socket in the state
   folder, while the server still serves herdr. Every terminal it starts carries `ovis.move=<id>`.
3. The agents start there. Before switching runtimes Ovis checks the conversation held by the new
   process. Claude Code needs its live session record, Codex needs a unique open rollout, and
   Agy and OmO need a confirmed session in the expected store. An unconfirmed resume rolls
   back. Check Terminal when a recovery launch could not be verified.

herdr is never closed or changed. On any failure before the switch is taken, every terminal labeled
with the move is ended, then each agent ended in herdr starts again in its own pane on its own
conversation, unless the pane has an agent again or the conversation runs elsewhere (the result
names those). Each step is written to `runtime-move-<port>.json` in the state folder before it is
taken; a server that stops mid-move leaves the move `interrupted`, and nothing is retried by itself.

Before it starts an agent on herdr-core, the move records the terminal it starts it in. An interrupted
move's result lists each agent by what the core it went to lists of that terminal, read straight over
the core's socket: still running there (that agent's own program in front), ended (no terminal at that
address, or it finished), or unknown (no answer, no recorded terminal, another move's label there, a
shell or anything else in front: an agent suspended in the background looks like a shell). Another
terminal naming the same conversation is not counted. An ended agent the move had ended in herdr can
be reopened in its own pane once, with one click that names the move and the agents shown: only when
its pane is a plain shell and no herdr pane names its conversation (what a launch's live-pane check
refuses), only from a server that serves herdr on the very socket the move came from (its real path),
under that session's move lock, and claimed in the journal before the start (`apps/host/services/machines/runtime-move-reopen.ts`).
A start whose answer was lost is listed apart, for the person to check that pane first.

After an interruption, use **Earlier sessions** to reopen OmO once its copy on herdr-core has ended.
Ovis cannot target the recorded herdr socket with OmO's shell launcher, so it leaves this step to you.

The journal has one lock, `flock(2)` on `runtime-move-<port>.journal.lock` beside it (`apps/host/services/machines/runtime-move-journal.ts`),
so servers that reach the state folder by another path or from another namespace still share it.
A move holds it from its first save to its outcome, and a reopen while it runs, so a journal whose lock
is held belongs to a live writer: nothing settles it, sets it aside or starts a move over it, and other
servers show a move in progress. The kernel frees it when that server dies, and the next server to read
the journal settles it, an idle one included. Setting a result aside takes the lock and names the move
it showed (a DELETE carries that journal id); another move there now is looked at again, never set aside.
A new move sets the last result aside only once its plan and the earlier-terminal check hold. A journal that cannot be read is kept and shown
as a result; a new move sets it aside, never deleted.
Settings > Runtime keeps the result reachable while an earlier move's terminals still run there.

To go back after a move, switch the runtime to herdr in Settings: herdr's workspaces, tabs and
shells are where they were, but the agents the move ended there stay ended (their conversations
run on herdr-core); end those on herdr-core first, then reopen them in herdr from Earlier sessions.

## Bringing herdr's work into the desktop app

The desktop app's server always serves its own herdr-core and never switches. When herdr's own socket is
on the PC (`herdr.sock` in herdr's config folder or `~/.config/herdr`; never `HERDR_SOCKET`, which there
names the app's adapter), the same move runs as an import: the plan is read from that herdr, everything
is built on the app's core, and there is no switch at the end. Settings > Runtime offers it on the herdr
TUI row as "Bring in…", and the app's own window suggests it once, as the move is suggested elsewhere.
Not on Windows.

The import only reads herdr. It types nothing there and ends nothing there: every agent waits for the
person to close it in herdr, then reopens on its conversation in the app, and a running command waits
for the person to end it in herdr (End, Force end and End all are not offered, and the server refuses
them). A start pins the herdr its plan was read from (its socket's real path, behind any linked folder) together
with that herdr's move lock, so an Ovis serving that herdr does not move it meanwhile; if discovery later
resolves to another herdr, the wait is dropped and nothing is built. A herdr whose socket is still there
but answers nothing offers no import, ends a waiting one (nothing is built yet, and its lock is let go of),
and an interrupted one is still shown. A socket file that is itself a link is refused: an Ovis serving herdr
by that name locks the link's folder, so the two locks would not exclude each other. The import builds only on the core the app's server has held since it
started, never on one hc's settings name later, and none is started without one. Its journal is kept as
`runtime-move-import.json`, so an import a crash interrupted is shown after the app comes back on another
port, and while herdr is closed. A rollback that cannot confirm the app's copies are gone says so. The
import's terminals on the app's core are the person's work from then on: they are never offered for
ending, and a second import is refused while any of them runs.

## One move at a time

Two Ovis servers can serve one herdr session: the PC's own and a connection server's bridge, say. Only one
moves it at a time: each takes an `flock(2)` lock on `runtime-move.lock` in the folder of that session's
socket (`apps/host/services/machines/runtime-move-lock.ts`), and a second server is refused (409 `already_moving`) while the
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
