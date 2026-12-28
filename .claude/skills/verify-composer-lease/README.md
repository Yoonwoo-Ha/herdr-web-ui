# Verify the composer draft's send lease

With Web Locks and a live lease, moving a draft does not make an acknowledged send available
again in the bounded browser model. Without locks, two Send presses can still hand off the same
draft. Acknowledgement can also lose another tab's edit. This check ends at the call to `onSend`;
it does not count messages the server accepts or executes.

| Rule | What TLC checks |
| --- | --- |
| `SentAtMostOnce` | At most one tab successfully hands off the tracked original, regardless of key. |
| `MoveNeverDuplicates` | No task leaves a lease-free original at both keys, and the original is not successfully handed off at **both** keys through the tabs' views. A transient copy prefix inside a move is not a task boundary. |
| `AckRemovesOnlySent` | Settlement does not erase a newly typed character in committed storage, even if its bytes equal the sent character. |
| `AgentOnlyNeverToShell` | The tracked, marked payload never leaves the composer without the agent-only restriction. This is a client obligation, not a terminal simulation. |

## One task, one view

`history` is a sequence of storage snapshots in write order. A tab chooses **one** prefix at
the start of a task. It may be stale, but the task cannot read text from one prefix and a lease
from another. A later task cannot go backwards. Writes change the named keys of the latest
store, not the entire snapshot read by the writer: two tasks can both read an old value and
the last writer wins. A task's writes appear in program order in `history`. These intermediate
snapshots are prefixes a later task may see, **not** steps at which a synchronous call yields.

One restriction is narrower than a browser: once a tab has written, the model's next view for
it includes every write made before that one by the other tab. A real per-tab cache can show a
tab its own write while another tab's earlier write is still on its way. No finding depends on
that extra staleness, but the main run holds only within this restriction.

`Handoff` is the entire claim callback; `Move` is the entire `drafts.move` inside
`carryPaneState`. Acquiring a Web Lock on a key puts a lower bound on the reader's view:
it includes the previous holder's writes through release of **that key's** lock. This models
visibility across serialized callbacks, not a general promise of fresh reads or a test of a
browser engine. The move uses the
old key's lock, not the new key's. On HTTP (or when the lock request is refused) there is no
such lower bound. `Ack` is the successful promise reaction chain: settle from one view, write
the remaining text, then remove the lease. These are not three schedulable actions.

`Deliver` is a storage-event task. It handles the oldest outstanding remote text/lease event,
but rereads the storage visible **at delivery**, which can already include later writes.
`EditBox` and `Retype` are separate input tasks. `Expire` advances past an abandoned
sender's lease deadline; it does not delete a storage key.

## Open findings

All five `finding-*` configurations use unmutated code behavior:

- `finding-http-claim`: without Web Locks, Send pressed in two tabs can hand off the same draft twice.
- `finding-http-move`: without Web Locks, a move that still sees the pre-claim prefix can hand off
  the draft at both keys.
- `finding-ack-edit`: an acknowledgement can erase an append another tab committed but this tab
  has not received (last writer wins).
- `finding-retyped`: a clear followed by a retype of the same bytes goes unnoticed, so the
  acknowledgement takes the retyped text as sent.
- `finding-expired`: a tab may retry once an abandoned lease is more than 120,000 ms old; this is
  the intended recovery, weaker than absolute at-most-once.

## Bounds and limits

- Two tabs, two keys, one tracked original and an empty or unrelated destination. Each tab can
  hand off the original once; at most one successful move, one edit episode (append or clear
  followed by retyping), and one abandonment per sender. `Cases` selects separate workloads,
  not their Cartesian product. Refused claims and moves need not take a step. This checks
  safety, not eventual event delivery, browser consistency in general or wall-clock timing.
- **Left out of the main run because a rule breaks with it:** `LockModes = {TRUE}` excludes
  the unlocked HTTP cases. `Interleavings = {}` excludes an ACK whose text view lags the
  committed edit (`staleAck`), and a same-bytes retype before the waiting sender notices the
  clear (`retypeBeforeRefresh`). The main run still allows remote edits and stale views on
  moves. `AllowExpiry = FALSE` excludes intentional retry. None of these constants changes an
  invariant; each finding restores the corresponding behavior. `broken-*` instead changes
  one modeled implementation choice to show that a rule can fail.
- **Actual lock boundary:** the `underSendLock` comment in `apps/web/src/lib/composerDraft.ts` describes
  the acknowledgement as part of the critical section. In `Composer.tsx`, a synchronous send
  result does settle there, but a promise result runs `settle` in `.then(...)` and `ended` in
  `.finally(...)`, **outside** `underSendLock`. The model considers the asynchronous path.
  `sendBeside` in `Composer.tsx` calls `begin(draftKey)` and `end` on **the same lease key**;
  that separate writer (quick replies and saved-draft actions) is **not modeled**.
- Tokens 1 and 2 are indistinguishable bytes in the box, but the oracle knows 2 was newly
  typed. Token 3 is an appended suffix; 4 is the unrelated draft. The workload only asks to
  send the original, not a newly typed copy. Command receipts and server deduplication are
  outside the model.
- The quote workload begins after both tabs have adopted the persisted source mark; the
  destination starts unmarked. It follows move, mark adoption and handoff, not quote creation,
  cold reads racing deletion or post-send edits. `passing-marked` checks both lock modes.
  Separately, `apps/host/core/pending-agent-only.test.ts` tests the server refusing marked sends
  when a shell is in front. No proof is claimed for arbitrary text starting with `>`.
- Only text, mark and lease keys are represented. Pane retirement, failed storage writes,
  attachments, reply-comment queues, receipt IDs and transport behavior are out of scope.

## Tell a real bug from a wrong model

Find the code named on each action. Identify the task boundary, its single read prefix, its
ordered writes and any lock handoff. Reject a trace that needs an update to land **inside**
one tab's synchronous task or a later write to arrive without its predecessor. A two-store
replay must reproduce the relevant tab views, not just share a map and interrupt getters.
`view.ts` labels actions for `/statechart`. Run `bun run verify:tla composer` to check every config
with `tla-ts` (no Java required; pass `--engine tlc` with `TLA2TOOLS_JAR` to cross-check against
official Java TLC). The code it names is the message box of 0.5.19, which this
repository has in the tag `v0.5.19` alone: the model is kept as the fast suite of `scripts/verify-tla.ts`.
