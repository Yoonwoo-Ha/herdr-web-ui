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
| COL-6: closed panes | Once the lifecycle stream has delivered a pane close, no queued status or replay for that pane may reach the consumer. | A closed pane returns to the roster or alerts. |

**Real:** `apps/host/herdr-host/collector.ts`, including its parsers, asynchronous reconciliation,
subscriptions, timers and handlers' actual arguments. No server, socket or herdr process.
`explore.ts` imports it directly. A `broken-*` run edits one uniquely matched fragment of
a disposable copy, rewrites only relative import paths to the original dependencies, imports
that copy and removes its directory. There are no production test hooks.

The bounded runs describe one herdr lifetime. A replacement *stream* in COL-5 still
belongs to that herdr. The collector, hub and alert tests separately change the daemon
identity across a read, a frame, a verification or an alert timer and reuse a pane ID.

**Described:** `herdr.ts` supplies both I/O dependencies. Each subscribe gets a new connection
with an immutable filter. Its start both activates the filter and delivers the acknowledgement;
until then no status events are queued. `pane_not_found` is possible only for a batch containing
a vanished pane, before start. An established connection may instead be lost without an error
frame. Local close never calls `onClose`; unread frames on a closed connection cannot be
delivered. Each live stream has an independent FIFO; a change not covered by any subscription
produces no later event. The structure connection starts before the first choice. The fake
checks that this connection also subscribes to focus and pane exits. Focus delivery and
reconnection are exercised separately in the collector tests.

**Independent evidence:** `observations.ts` reads neither `heard`, generation counters nor any
other collector field. COL-1 honors `newer` on the callback just as a consumer must. COL-2
compares source revisions on the fake's captured pane and FIFO packet, and request/delivery
action numbers (not milliseconds, and not the collector's `replay.askedAt`). COL-4 gets its
starting working status from the first non-superseded baseline, subsequent event/replay or
resync; a later ordinary baseline cannot erase the alert obligation. A further status change
supersedes an unread intermediate finish. A newly created pane with no prior reading does not
owe an alert by this rule. COL-5 compares actual connection identities at request and response.
COL-6 records delivered closes at the handler boundary. The collector unit tests also
exercise ID reuse after an exit or close, including a new subscription to the same set of IDs.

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
first; `apps/host/herdr-host/collector.test.ts` covers that re-read), arbitrary clocks, both spellings of rest in the same execution,
arbitrary sleep lengths, split registration/ACK, unbounded delays/faults, a failed snapshot,
focus, move, exit, tracking, restarting herdr, connection loss on the lifecycle channel, or
the downstream push policy. No assumption that a pending event arrives before replay settle.
`formal/status-collector.tla.ts` drives the same collector through a move and a focus in a short gap
(`bun run verify:tla status-collector`), under the assumption about order its header names.

Each run's bounds are in `check.ts` `runs`: initial panes (`initial`), status changes (`changes`),
whether a pane opens or closes (`structure`), status losses or refusals (`faults`) and backstop
fires (`ticks`). Rest is `idle` except `backstop` (`done`). Each run's `expect` is its verdict.

## Diagnose a break

`scripts/verify-status-collector.test.ts` prints how to run every check when the covered code
changes. `WRONG` or a missing mutation site is a failure.

1. Walk the printed path. For each packet, check the filter, FIFO, close/ACK and frame shape
   against `subscribeEvents` in `apps/host/herdr/client.ts` and the socket subscription it reaches,
   `socketSubscribe` in `apps/host/herdr/legacy/socket.ts`. For a snapshot, find its request,
   source revision, answer, outstanding generation and settle timer. Only I/O and timer
   boundaries admit another step. Check the oracle's obligation against the rules above;
   a later baseline is neither a done alert nor evidence that an older event never arrived.
2. Play that path without the explorer, using `fakeHerdr`, `hold`, `answerAll`, `start`,
   `drop`, `elapse` and the recorder pattern in `apps/host/herdr-host/collector.test.ts`. Assert the wrong
   callback/output, not just the input order. If the real collector does not produce it, fix
   the fake or oracle. If it does, keep the rule, report the trace and commit a separate
   failing regression test. Do not repair the collector as part of this verification.
