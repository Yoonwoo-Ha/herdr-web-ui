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

## What it has found

All five `finding-*` configurations use unmutated code behavior.

| Config | Reachable order | Interpretation |
| --- | --- | --- |
| `finding-http-claim` | Send is pressed in both tabs without Web Locks. The second tab's entire claim still sees the prefix before the first tab published its lease. | Two handoffs from the same key; a late storage **event** alone isn't enough if the lease is already visible. |
| `finding-http-move` | Without Web Locks one tab claims the old key. The mover still sees the pre-claim prefix, moves the draft in one task, then sends from the new key. | Two handoffs at different keys. No callback interrupts `move`. |
| `finding-ack-edit` | The other tab has committed an append. The acknowledging tab has not received it: its entire `settle` reads the original and writes an empty remainder. | Last writer wins. The append precedes the ACK task, not a point between two of its instructions. |
| `finding-retyped` | The other tab clears, then retypes the same bytes. The ACK sees the **latest** text, but the sender has not noticed the intervening empty box. | `pending.edited` is still false. A fresh read does not recover edit history. |
| `finding-expired` | A second tab explicitly retries after the abandoned lease is strictly more than 120,000 ms old. | Intended recovery; absolute at-most-once is stronger than the live-lease contract. |

**Withdrawn: `finding-secure-move` was a model error, not a product bug.** Once the claim has
released the source lock, the mover's view includes the claim. Its possible prefixes show
(original text, live lease), (cleared text, live lease), or (cleared text, released lease).
None permits copying the acknowledged original. The old trace combined text from before the
ACK with a lease read after it, inside one synchronous `move`. A fake storage getter that runs
the ACK between those reads does not reproduce the task semantics of Chromium, Firefox or
WebKit assumed here. `passing-secure-move-keys` now checks **both** move and send rules, with
no scheduling exclusion for an acknowledgement near a move.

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
- **Actual lock boundary:** the `underSendLock` comment in `src/lib/composerDraft.ts` describes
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
  Separately, `server/core/pending-agent-only.test.ts` tests the server refusing marked sends
  when a shell is in front. No proof is claimed for arbitrary text starting with `>`.
- Only text, mark and lease keys are represented. Pane retirement, failed storage writes,
  attachments, reply-comment queues, receipt IDs and transport behavior are out of scope.

## Run the check

From the repository root, set `TLA2TOOLS_JAR` to the absolute jar path. Copy the folder: TLC
writes beside the model.

```sh
export TMPDIR="$HOME/.cache/ovis-tmp/composer-lease"
mkdir -p "$TMPDIR"
dir=$(mktemp -d "$TMPDIR/tlc-XXXXXX")
cp -R .claude/skills/verify-composer-lease/. "$dir/"
cd "$dir"
for cfg in *.cfg; do
  name=${cfg%.cfg}
  java -Djava.io.tmpdir="$TMPDIR" -cp "$TLA2TOOLS_JAR" tlc2.TLC -workers 8 \
    -config "$cfg" -metadir "$dir/meta-$name" ComposerLease.tla > "$name.log" 2>&1
  printf '%s: exit %s\n' "$cfg" "$?"
done
```

### Tell a real bug from a wrong model

Find the code named on each action. Identify the task boundary, its single read prefix, its
ordered writes and any lock handoff. Reject a trace that needs an update to land **inside**
one tab's synchronous task or a later write to arrive without its predecessor. A two-store
replay must reproduce the relevant tab views, not just share a map and interrupt getters.
`view.ts` labels actions for `/statechart`. When a pin drifts, follow the procedure printed by
`bun test scripts/verify-composer-lease.test.ts`: update the model, check every config, then
`bun scripts/verify-composer-lease.ts --record` only after verifying the changed code.

### Recorded run

TLC 2.19 (tla2tools 1.7.4), Temurin 21, eight workers. Counts are distinct states; depth is
TLC's search depth, not necessarily witness length. Wall time includes startup, not slot wait.
Passing runs exhaust the graph; parallel early-stop counts can vary.

| Config (`.cfg`) | States | Depth | Wall | Verdict |
| --- | ---: | ---: | ---: | --- |
| `ComposerLease` | 1,030 | 10 | 1.28 s | No error, all four rules within the main bounds |
| `finding-http-claim` | 10 | 3 | 1.06 s | `SentAtMostOnce` violated |
| `finding-http-move` | 94 | 5 | 1.04 s | `MoveNeverDuplicates` violated |
| `finding-ack-edit` | 72 | 5 | 1.05 s | `AckRemovesOnlySent` violated |
| `finding-retyped` | 98 | 6 | 1.03 s | `AckRemovesOnlySent` violated |
| `finding-expired` | 45 | 5 | 1.04 s | `SentAtMostOnce` violated (intended retry) |
| `passing-secure-claim` | 240 | 8 | 1.14 s | No error |
| `passing-secure-move-keys` | 158 | 9 | 1.15 s | No error, both move and send rules |
| `passing-marked` | 848 | 10 | 1.30 s | No unrestricted marked handoff |
| `broken-lease` | 10 | 3 | 1.05 s | `SentAtMostOnce` violated |
| `broken-move` | 35 | 5 | 1.05 s | `MoveNeverDuplicates` violated |
| `broken-prefix` | 48 | 5 | 1.03 s | `AckRemovesOnlySent` violated |
| `broken-restriction` | 4 | 2 | 1.02 s | `AgentOnlyNeverToShell` violated |
