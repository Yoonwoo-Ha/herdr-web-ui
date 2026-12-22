# Verify the pending-message lease

When a browser disconnects, the host can still send a follow-up that Ovis already accepted
for the agent's next turn. The same queue row gets a separate, revocable lease for the original
target. The old connection loses its authority to type. The host cannot take over a held row,
a first message, a request awaiting acceptance, or a send already in progress.

The lease can change while the host awaits a reply. TLC checks the TLA+ model for every
ordering of the modeled events, including a disconnect or revocation during a write check.

## The rules

| Rule | What it says | What a break does |
| --- | --- | --- |
| `AcceptedQueueSurvivesClose` | An accepted automatic follow-up keeps its queue position and gets a host lease when the transport closes. | The message stays held until the sender returns. |
| `NoTypingAfterLeaseLoss` | Every write needs a valid lease. Leaving the pane, switching to watch mode, losing the attachment, or disconnecting ends the client's lease. Revoking the host lease stops writes even during an automatic send. | A stale send writes into the terminal. |
| `ConfirmationHonored` | When a connected socket write asks for asynchronous confirmation, it must receive a positive answer before writing. A positive answer does not replace the live synchronous lease check. | A refused request still reaches the terminal. |
| `FirstMessageOnlyByItsPage` | A first message is typed on its own only through the page that sent the create request, and never once that page has left the pane, closed or switched to watching since the request came, also while the workspace was made and the agent launched. | Another device, or a page that returned, types it unasked. |
| `TypedAtMostOnce` | A message is pasted once and gets one Enter of its own, whatever fails in between. One that went to the agent as data (Codex's `turn/steer` or `turn/start`) has had both: it is never typed as well, also when no answer to it came. A definitive steer refusal cancels the assumed delivery. Ovis holds the queued followers before it settles the refused message as held. (The keys a Send now presses after that Enter, Codex's Escape, agy's alt+m and Grok's second Enter, are not counted.) | The agent gets the message twice, or a half-typed message is typed again behind itself. |
| `FirstMessageHeldOncePageLeft` | A first message whose page left is held, not left waiting. | The pane's other queued messages wait behind it for ever. |
| `LostLeaseStaysHeld` | A queued follow-up must still have the sender's authority or a valid handoff to the host. | A revoked message returns to the queue. |
| `QueueWaitsForToldTurnEnd` | While the queue waits for a turn's end the agent itself tells (a Codex on the server Ovis started: `turn/completed` for the turn `turn/start` answered with, or for one that server says the thread runs), it types nothing on its own: no queued message, and none sent to the queue and typed at once. A Send now is the user's own. | The next message is typed into the turn the one before it started. |

## Run the check

The model is `PendingLease.tla` in this folder. Run `bun run verify:tla pending` to check
`PendingLease.cfg` and every `broken-*.cfg` with `tla-ts` (no Java required; pass `--engine tlc`
with `TLA2TOOLS_JAR` to cross-check against official Java TLC). `scripts/verify-pending-lease.test.ts`
prints the full verification procedure when the covered code changes. Each `broken-*` config breaks
the code one rule guards and names that rule alone; one that stops breaking means the model no
longer checks that rule.

## Tell a real bug from a wrong model

When a rule breaks, go through the path `/statechart` reports, step by step:

1. Find the step's action in `PendingLease.tla` and open the code its comment names.
   Can the code take that step in that state? A step the code cannot take is a wrong model.
2. Is the step one stretch of code with no `await` on I/O in it? The model lets any event land
   between two steps. If the code runs both steps with no herdr call, timer or file read between
   them, the model split them wrongly.
3. Play the path on the real code. `apps/host/core/pending.test.ts` shows the harness:
   `createPendingDelivery` with a fake `sight`, `clientSnapshot` and `serialize`, and
   `mock.module("../herdr/client.ts")` to record `paneSendText` and `paneSendKeys`. Make
   `clientSnapshot` wait on a promise the test holds: that is the `await` at which the test plays
   the path's event (`delivery.holdPending(client, pane)` is what `detach()` calls, and
   `delivery.holdPending(client)` what a switch to watching calls). Then read
   `delivery.pending.list(client, pane)` and the recorded writes.

A path the real code follows is a bug: report it with the path, and leave the rule and the model
as they are. A path it cannot follow is a wrong model: correct the action, then run the main config
and every `broken-*` config again.

## When you change the covered code on purpose

1. Change the actions that stand for the code you changed, so that the model describes the new
   code. Keep one action per stretch of code without an I/O `await`. A new event that takes the
   pane or the right to type from a connection also calls `Lose`, which is what the rules are
   stated on. A new way to type a pending message goes through `Write`.
2. A new rule gets a `Break…` constant and a config of its own.

Never weaken a rule or delete an event to make a run pass. When the product should behave
differently, say so to the maintainer first.

## What the model covers and assumes

- **Bounds.** One pane. Two connections, `a` and `b`; a reconnect is another connection. One
  message that `a` queues or holds, and at most one first message, asked by `a` or by `b`. `a`
  sends its message only once the first message is listed. One frame at a time waiting for the
  pane's lane. Attaches, detaches, attach restarts, mode switches
  and retries are not bounded.
- **Transport close.** `Close` transfers the lease on the existing queued row before the client
  leaves. `DrainClaim` takes the row's current lease, even if `DrainPick` ran before the close.
  The host can then send after the last page disconnects. A claim that already took a client
  lease loses it on close. A first message still depends on its own page.
- **Revocation.** `RevokeHost` represents device or gate revocation, a lock, or loss of the
  original target. It holds a waiting row and stops a claimed send at its next guard.
- **Recovery.** A second connection can represent the same device and browser recovering
  controls. **Send now** claims the same row with that connection's fresh client lease.
  If the successor leaves the pane or switches to watch mode, model `RevokeHost` before
  `Detach` or `Observe`. If it disconnects during an automatic send, model `RevokeHost`
  before `Close`. A disconnect while the row still waits leaves the host lease intact.
  The model allows revocation at any step and assumes the host verified the browser and
  device. Host tests check the match, the events that trigger revocation, and the target identity.
- **One step.** Code between two `await`s on I/O is one step. A chain of `await`s on values that
  are already settled counts as one step too: no frame, timer or herdr reply runs inside it. A
  herdr write and the synchronous guard asked right before it are one step (`herdrRpc`'s `guard`).
  `BeginConfirmation` is a separate step on the connected path with an optional `await confirm()`;
  attachment, connection and authority changes can interleave there. The result and the **current**
  lease must both allow the write. A timeout or close during the await ends the attempt; a late
  completion cannot write (`settled`). An overlapping drain cannot start a second check (`writing`).
- **Socket boundary.** Pending Codex sends confirm the original thread before a paste, Enter or
  follow-up key. Each write also checks the current selection and lease synchronously.
  The model checks the ordering of confirmation and the guard. The host tests check thread identity.
  A complete newline-terminated frame is one modeled write. A partial frame cannot
  be acted on. Every drain repeats the same checks. A cut-short frame may leave delivery uncertain.
  The model does not simulate byte offsets or the agent's editor. The backpressure and zero-byte
  refusal cases run on real fixture sockets in `apps/host/herdr/rpc-write.test.ts`.
- **Identities.** The code compares objects (the attachment, its process, the authority). The
  model keeps the answer of each comparison on the lease (`a`, `p`, `k`), which is the same thing
  and needs no bound on how many objects are made.
- **Where it starts.** With a create request that carries a first message just read by its route
  (`askFirstMessage`), or with none. The pane is there from the start. In the code herdr makes it
  a moment later and may tell pages of it before the route learns its id: what happens to it until
  then is kept on the request (`early`) and counted when the route names the pane (`at`).
- **The agent's queue.** `AcceptTypeNow` covers a targeted native submission during a turn.
  The host checks the same lease before the paste and the agent's queue shortcut.
  `TypeNowWaits` covers the return to Ovis's queue before any write.
- **Wider than the code.** The queue may take up a message at any time: the agent's status and the
  turn gate of `PendingInputs` are left out, except the wait for a turn's end the agent itself
  tells (`turnWait`, beside `toldTurn`, which says that the agent runs such a turn whatever the queue registered), which may be told, or become untellable, at any time. Every send may ask the
  agent's data channel, whatever agent it is, and get any of its answers: nothing went, it went
  and was taken, it went and was taken as a turn whose end will be told, it went with no answer,
  the agent's own server says a turn runs, it no longer shows the thread the message is for (held,
  never typed), or a Send now's steer went and was refused in words that prove nothing was taken
  (held, never typed). Every check on the agent (its process, session,
  screen) is a refusal that may come at any time. A mirrored pane may restart like a pty. These
  add orders the code cannot take, so a pass still holds for the code.
- **Folded into another step.** The keys a Send now presses before its paste to empty Claude's
  box (`freeClaudeBox`) and the several writes of a paste with skills (`typeWithSkills`) each ask
  the same lease as `Paste`: a write there without that guard is a new step that calls `Write`
  with no `Authorized`. An attach is one step: the claim a page has while its attach still waits
  on herdr is not told apart from membership. A detach then holds as one of a member does, and an
  attach that fails leaves no hold, which is a page that never opened the pane. A chat message
  sent at once that is queued after all behind a starting omp is a queue request (`Submit`) when a
  lease could be taken as its frame came: that lease is the one it keeps.
- **Not covered.** The model checks safety and preservation of the row on close. It cannot
  guarantee that the agent becomes ready or that a drain runs. `verify-turn-gate` covers how
  `PendingInputs.apply` uses herdr statuses to wait for the previous turn to start and finish,
  including when the agent can no longer report the end of that turn. Whether Codex's server tells the right
  turn's end (`Connection` in `apps/host/approvals/codex.ts`: its tests). Which agent, process or session a message is typed into. A
  pane that ends or moves, beyond its attachment closing (`holdPendingPane`, `movePendingPane`).
  Discard. A chat message sent at once to a pane that was not ready as its frame came, and is then
  queued behind a starting omp (`way = askFirstMessage(client.data.connectionId)` notes a leave
  meanwhile via `way.left`, then takes its first lease in the lane). Immediate sends and a
  held copy's resend (`resend_id`) are outside this queue model. The guarded immediate path
  for Pi and targeted Antigravity messages uses `dispatchPendingText` with the current
  connection's lease. The Antigravity visit is checked again at paste and Enter. See
  `apps/host/core/agy-owner-gate.test.ts` for a switch during either connection. An immediate message
  to a Codex on Windows uses it as well, under a lease that asks only whether its sender may still
  type (`SenderLease`): it goes on when its page leaves the pane (`keyed-paste.test.ts`). The other
  immediate paths have their own authorization checks. A page that
  switches to watching and back while the server still reads its create request's body: the
  request counts from when the route has read it. Pi receipts and Codex transcript reconciliation
  (`reconcileCodexDeliveries` / `confirmRecorded`, which only consumes an already-uncertain row).
  Several panes, several queued messages of one connection, a remote PC's relay connection. What
  herdr or the agent do with the bytes. Whether the model matches code that changed since `pins.json`
  was last recorded.
