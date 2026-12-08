# Verify the status collector

Does a pane still get its done alert when the list of panes changes beside it? The
collector reads snapshots and two independent streams. A snapshot reply can beat a
previously sent event, or arrive while the status connection it was meant for is gone.
These checks drive `startStatusCollector` itself, not a translation of its reconcile loop.

| Rule | What it says | What a break does |
| --- | --- | --- |
| COL-1: convergence | At quiescence, with a live status stream and no outstanding loss, each listed pane's last `onStatus` or non-`newer` baseline/resync reading equals herdr's current status. | A consumer is left showing the wrong status. |
| COL-2: no stale replay | If an event told a pane's status after a snapshot was requested, a later replay of that snapshot cannot go behind the revision that event told. | The consumer goes back in time, possibly reopening a finished turn. |
| COL-3: coverage | At quiescence exactly one live status connection covers precisely the listed IDs, or none when the list is empty. | A present pane can change unheard, or a stale subscription remains. |
| COL-4: short-gap finish | A known-working pane finishes while no live stream covers it. If it stays finished and present, with no intervening unknown loss, `onStatus` must tell that finish. A baseline/resync alone does not count. | Status may look correct but the done alert never comes (#245). |
| COL-5: silent recovery | After an established stream is lost, do not replay alerts during recovery; resync from a request made with the replacement stream already started. At quiescence a nonempty roster must no longer await that resync. Short gaps do not warrant resync. | Old work alerts as new, or a consumer never learns what changed during the outage. |

**Real:** `server/collector.ts`, including its parsers, asynchronous reconciliation,
subscriptions, timers and handlers' actual arguments. No server, socket or herdr process.
`explore.ts` imports it directly. A `broken-*` run edits one uniquely matched fragment of
a disposable copy, rewrites only relative import paths to the original dependencies, imports
that copy and removes its directory. There are no production test hooks.

**Described:** `herdr.ts` supplies both I/O dependencies. Each subscribe gets a new connection
with an immutable filter. Its start both activates the filter and delivers the acknowledgement;
until then no status events are queued. `pane_not_found` is possible only for a batch containing
a vanished pane, before start. An established connection may instead be lost without an error
frame. Local close never calls `onClose`; unread frames on a closed connection cannot be
delivered. Each live stream has an independent FIFO; a change not covered by any subscription
produces no later event. The structure connection starts before the first choice.

**Independent evidence:** `observations.ts` reads neither `heard`, generation counters nor any
other collector field. COL-1 honors `newer` on the callback just as a consumer must. COL-2
compares source revisions on the fake's captured pane and FIFO packet, and request/delivery
action numbers (not milliseconds, and not the collector's `replay.askedAt`). COL-4 gets its
starting working status from the first non-superseded baseline, subsequent event/replay or
resync; a later ordinary baseline cannot erase the alert obligation. A further status change
supersedes an unread intermediate finish. A newly created pane with no prior reading does not
owe an alert by this rule. COL-5 compares actual connection identities at request and response.

## Search and bounds

Start with `p` or `p,q`, working. Choose any enabled next input, including while the **first**
snapshot is pending: change *any* present pane between working and the run's resting status;
open `q` beside `p` or close any pane; deliver one FIFO head; accept or refuse a status
batch; lose the status stream; answer the pending snapshot; fire the earliest eligible timer.
An open pane starts working. There is no ID reuse. A snapshot may answer ahead of at most one
queued status packet (per answer). It may return **any** roster that existed between ask and
answer, including one no longer current. A callback/microtask chain runs to completion before
the next choice (`setImmediate` is the boundary, not a fixed number of promise flushes).

`clock.ts` controls timeout, interval, cancellation and `Date.now()` in the explorer process
only. Wire actions take zero virtual milliseconds; a timer advances the clock to its deadline.
Equal deadlines use registration order. A run's backstop budget counts actual interval fires;
quiescence means no unfinished request, unstarted subscription, FIFO packet or one-shot timer.
Check quiescence even if more environment inputs are allowed, not just after exhausting budgets.
A batch naming a gone pane cannot be acknowledged: a prefix needing another refusal after the
fault budget is spent has no in-bound continuation, not a quiescent result.

The collector's closure is opaque. We enumerate a depth-first choice tree, replaying from a
fresh collector and fresh fake for each leaf; the next leaf increments the last choice with
an unvisited sibling. No hash of visible state can merge two distinct hidden histories. The
reduction is moving the snapshot's read point to its answer: the read has no external effect,
and between two world mutations it returns identical data. Choosing one of the images saved
on those mutations covers every possible read point without interleaving an invisible action
through every delivery and timer. The 80-action circuit breaker throws, never counts a cut-off
subtree as verified. A reported witness is deterministic, not necessarily shortest.

This is not a proof about the lifecycle subscription starting after a snapshot was read (the explorer starts it
first; `server/collector.test.ts` covers that re-read), arbitrary clocks, both spellings of rest in the same execution,
arbitrary sleep lengths, split registration/ACK, unbounded delays/faults, a failed snapshot,
focus, move, exit, tracking, restarting herdr, connection loss on the lifecycle channel, or
the downstream push policy. No assumption that a pending event arrives before replay settle.

## Measured runs

Local runs on the P620, one process each, Bun 1.4.4, collector at `f3a21b4b1f`. Rerun for the lifecycle
subscription's first-start reconcile on pen-cc-06 (Bun 1.4.4): every verdict, execution count, excluded count and
depth unchanged (the explorer starts that subscription before its first snapshot is answered).
Bounds below are **initial panes / max status changes / max open-or-close / max status
loss-or-refusal / max backstop fires**. Rest is `idle` except `backstop` (`done`).
Executions count distinct terminal schedules, not distinct internal states; the excluded
column is the subset ending at the refusal budget. Mutants stop at their first witness.
Depth is the greatest number of inputs exercised, not a pruning threshold. Seconds are
elapsed search time and exclude the slot wait and process startup.

| Run | Bound | Executions | Excluded | Depth | Seconds | Verdict |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| tiny | 1/1/0/0/0 | 9 | 0 | 6 | 0.004 | holds |
| growth | 1/2/1/1/0 | 5,071,366 | 0 | 20 | 422.397 | holds |
| shrink | 2/2/1/1/0 | 2,205,698 | 0 | 20 | 190.707 | holds |
| backstop | 1/3/0/1/1 | 188,717 | 0 | 16 | 12.805 | holds |
| repeated-loss | 2/2/0/2/0 | 23,062 | 0 | 16 | 1.823 | holds |
| broken-col-1 | 1/1/0/0/0 | 1 | 0 | 5 | 0.003 | COL-1: swallowed event |
| broken-col-2 | 1/2/0/0/0 | 14 | 0 | 8 | 0.010 | COL-2: replay of revision 1 after event 2 |
| broken-col-3 | 2/1/0/0/0 | 1 | 0 | 1 | 0.002 | COL-3: multi-pane set never subscribed |
| broken-col-4 | 1/1/0/0/0 | 6 | 0 | 5 | 0.004 | COL-4: gap finish only baselined |
| broken-col-5 | 1/1/0/1/0 | 1 | 0 | 7 | 0.003 | COL-5: no post-loss resync |

## Recheck or diagnose a break

1. From the repo root, `export TMPDIR=$HOME/.cache/ovis-tmp/status-collector; mkdir -p "$TMPDIR"`.
   Set `check=.claude/skills/verify-status-collector/check.ts`. `bun "$check" --list` lists
   names; run each as its own process with `bun "$check" <name>` (e.g. `bun "$check" tiny`). With no name the
   script runs them all sequentially. `WRONG` or a missing mutation site is a failure.
2. Walk the printed path. For each packet, check the filter, FIFO, close/ACK and frame shape
   against `subscribeEvents` in `server/herdr/client.ts`. For a snapshot, find its request,
   source revision, answer, outstanding generation and settle timer. Only I/O and timer
   boundaries admit another step. Check the oracle's obligation against the rules above;
   a later baseline is neither a done alert nor evidence that an older event never arrived.
3. Play that path without the explorer, using `fakeHerdr`, `hold`, `answerAll`, `start`,
   `drop`, `elapse` and the recorder pattern in `server/collector.test.ts`. Assert the wrong
   callback/output, not just the input order. If the real collector does not produce it, fix
   the fake or oracle. If it does, keep the rule, report the trace and commit a separate
   failing regression test. Do not repair the collector as part of this verification.
4. After a covered edit, all real checks must match their documented verdict and every mutant
   must still break its own rule. Update the measurements, then run
   `bun scripts/verify-status-collector.ts --record` and commit the pins with the verified code.
   `bun test scripts/verify-status-collector.test.ts` checks comment-insensitive AST pins and
   runs the small real and mutated copies in separate processes.
