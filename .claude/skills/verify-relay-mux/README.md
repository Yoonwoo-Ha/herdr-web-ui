# Verify relay mux credit, flight and retirement

Two real `MuxEngine`s open streams, send encoded frames and consume actual bodies and WS messages.
The only carrier is a pair of in-memory FIFOs. A successful local send appends bytes; it does not
deliver them or acknowledge them. Delivery passes the unchanged head to the peer's `receive`.
There is no socket, relay, account, random sampling, production patch or snapshot of a JS promise.
`scripts/verify-relay-mux.ts` prints how to run the check when a covered decision changes.

## What can happen next

`pair.ts` authenticates the two test endpoints directly, opens the workload's streams and delivers
OPEN/ACCEPT/headers and their receipts in a fixed setup order. All checks, including flight and
reservations, are already on during setup. Scheduling starts with empty FIFOs and no outstanding
flight. In one step, one endpoint can receive **one** FIFO head, write its next application chunk,
issue a body read (even before DATA), accept one WS message, or end/close. In the named scenarios
it can also stop an upload, reset a stream, complete asynchronous cleanup, or fire a close deadline.
Each step drains the local promise jobs before the next external choice. Body reads and blocked
writes can still be pending then. Every intermediate send is observed, not just the final stats
of a pump that submitted several frames.

| Scenario | Work submitted before a normal finish |
| --- | --- |
| `http` | GET; two server writes of 1 and 2 bytes, separate END, client reads to EOF. |
| `ws` | One 2-byte message each way, client close once it sees peer DATA, real peer close reply. Acceptance may be delayed through close. |
| `reset` | HTTP as above; client may reset at any live step. Server disposal returns a promise; its completion is a separate step even on the normal path. |
| `timeout` | WS as above; at most one local clock can advance to the armed 5 s deadline instead of delivering the close. A timeout is not a clean finish. |
| `stop` | POST; two writes and END each way, a body reader on each end. The server may explicitly stop the upload or end its response early. |
| `mixed` | Both GET and WS active on the same carrier. Same operations and sizes as `http` + `ws`. |
| `credit` | GET; the first write is 320 KiB + 1 byte (21 DATA frames), the second 2 bytes. Flight receipts alone cannot unblock the last fragment. |
| `pressure` | Same GET plus WS, 128 KiB server message and 2-byte client message. Synthetic padded wire cost `max(16 KiB, 4 × ceil((frame.length + 24) / 3))`. One control fills its entire reserve; bulk and interactive compete for ordinary flight. |
| `ws-window` | One WS, each side offers a full 1 MiB message (65 DATA frames) and a separate 2-byte message. The latter needs application credit, not just a wire receipt. |
| `resume` | WS as above, with a real `ResumeAdapter` between each engine and its carrier (below). At most one cut, at any step after setup while work is left. |

## The resume scenario

Each engine's `send` and clock are its end's `ResumeAdapter` (`packages/mux/relay-resume.ts`), wired as
`apps/host/relay/session.ts` and `packages/mux/relay-channel.ts` wire them. Every record handed to an end goes
through `inbound`, and then `creditReceipt`, before the engine. The steps the scenario adds, each one choice:

* `cut carrier`: both FIFOs are emptied, and the carrier of each end swallows whatever is written to it
  later, as a dead socket does.
* `lose carrier`, once per end and in either order: that end notices and calls `suspend`. Until then it
  keeps writing into the dead carrier; after it, its pump parks with at most one frame in hand, unnumbered
  (a parked receipt is dropped at the resume).
* `resume on a new carrier`, once both ends noticed: the request signs the client's `received` and
  `submitted` and the answer the PC's (nothing reaches either end while both are suspended, and a parked
  frame is not numbered, so they cannot move). The client writes its receipt, its first record on the new
  carrier.
* `receive receipt` at the PC: `grantReplay` with the client's `submitted`, the proof written, then
  `acknowledge` and `resume` with the client's count; only when `resume` installed the carrier is the
  receipt handed on like any record (session.ts `confirm`, resume-table.ts `record`).
* `receive proof` at the client: `grantReplay` with the PC's `submitted`, `acknowledge`, the proof counted,
  `resume` with the PC's count, then the proof reaches the engine (relay-channel.ts `adopt`).

A pump parked with no live carrier is expected, so the settle check asks for an idle sender and a paid
receipt only while the adapter has one. The finish check also finds a close deadline that a thaw moved
to the adapter's 10 s grace. The attempt rules, deadlines, lanes, keys and refusals of the resume
handshake are not modelled: they are E-02's tests. Neither are the terminal paths (who retires a
carrier, the order of wipe and close, a session that did not select resume), a second cut, nor a cut
during the resume. `formal/relay-resume-adapter.tla.ts`, `relay-resume-table.tla.ts` and
`relay-resume-attempt.tla.ts` check those, each on one end alone, but not a session that did not select
resume, nor the order of wipe and close.

Apart from `pressure`, wire cost is the encoded length + 24 bytes. Neither the real frame sizes,
engine windows nor flight constants are shrunk. Cost is charged even to tiny counted frames;
RECEIVED itself is exempt. Time is frozen except for `timeout`, with no route deadlines. An
unread message is not a reason for the harness to advance a slow-consumer timer to make progress.

## What the oracle checks

| Rule | Evidence independent of the engine's decision |
| --- | --- |
| `CreditRespected` | Count DATA actually submitted on each stream, CREDIT delivered to its live sender, and CREDIT actually submitted by its receiver. Check the send window and v1 ceiling at submission; check each live DATA arrival against credit already granted. Compare with public stream counters, and compare consumption after jobs settle with completed body reads / WS acceptances. Late frames for retired streams still count for receipts, not for stream credit. |
| `FlightCaps` | Classify each submitted frame by the workload route and frame type. Sum protected costs in the suffix after the last delivered cumulative receipt: control ≤ 16 KiB, ordinary ≤ 408 KiB, its bulk subset ≤ 384 KiB, ordinary + control ≤ 424 KiB. Bulk is not counted twice. |
| `ReceiptSymmetry` | A separate per-direction wire log counts every non-RECEIVED submission and arrival, even after retirement. Each outgoing cumulative receipt must report exactly the counted arrivals and advance. Only delivering a receipt advances the log's release cursor. Compare its counters and all three byte totals with engine stats; no flight may remain at finish. An unexpected session failure is always a failed run. |
| `Progress` | An idle pump owes no receipt, including when control flight is full. At a maximal schedule every stream must have both ends finished and be retired; clean HTTP reaches EOF with all intended response bytes, WS delivers all intended messages/bytes and notifies close once per endpoint. A stopped upload need not deliver its unsent bytes. Only the explicit reset/timeout workloads allow the corresponding cancellation. No 5 s timer remains after a clean finish. |
| `ReservationBalance` | Keep the stream handles, including after disposal. Each admitted, not-yet-retired HTTP/WS stream must own exactly its v1 window; a retired stream owns zero. Compare count and sum to endpoint stats at every step. Cancelled streams awaiting cleanup are still charged. |
| `ExactlyOnce` | Copy every non-RECEIVED frame an engine submits, in order, outside any adapter. Before the peer's engine is handed a frame, it must be the next copy byte for byte: a frame handed twice or skipped fails there, and at finish every copy must have been handed. In every scenario; without a cut it holds by FIFO order. |

## Why replay and reduction are sound within these bounds

`explore.ts` does depth-first **stateless replay**. Each alternative starts from new engines, app,
clocks, wire logs and FIFOs and re-executes the choice labels; a missing replay choice is an error.
It follows the first available continuation in the current instance and saves only prefixes for
the alternatives. There is no heap serialization or merging by a hash of stats (equal stats need
not mean equal queued frames, pending reads, commitments or timers).

* **All orders:** sleep sets suppress only permutations of independent events. Two *already enabled*
  non-timer steps at opposite endpoints change different engines, app actors, clocks and wire
  accounts. They can both touch one FIFO only as append and removal of an **already present head**;
  those commute and yield the same bytes and remaining queue. Neither step disables the other.
  Promise callbacks cannot introduce a hidden peer delivery: send only appends. All safety checks
  are endpoint-local; the intermediate local post-state of each step is checked in either order.
  End-state checks see the same pair. Thus exploring `a;b` covers `b;a` for these rules. An earlier
  sibling sleeps only across independent steps, and wakes on a dependent step. Same-endpoint
  events (even on different streams) are never presumed independent. Ticks share a one-fire
  budget and are never commuted. The cut (it empties both FIFOs) and the resume step (it reads
  both ends' counts) are never commuted either. A `lose carrier` step changes its own end only.
  This argument needs rechecking if, e.g., a callback starts consulting peer state or send starts
  delivering inline.
* **At most D deviations:** at every step enumerate every enabled alternative to the first choice
  until D such alternatives have been taken. Choosing the first costs nothing, so alternatives
  remain possible **anywhere**, including behind the last DATA or at retirement. At D, execute
  the remaining first choices **to completion**, with every assertion still on. The baseline visits
  client before server, app before incoming FIFO, then timer (see `choices`). The work and input
  are finite, so draining in that order eventually serves both sides unless something is stuck.
  There is **no sleep-set pruning in these runs**: swapping independent steps could change their
  deviation cost. This is an explicit bound, not a claim about orders beyond D.

A client engine paces its own OPENs (16 a second, 32 at once, under the server's 32/64 OPEN bucket). Every
workload opens at most two streams with time frozen, so that gate is open on every explored path and adds no
choice; a held OPEN, its refill wake and a long burst are covered by `packages/mux/relay-mux-engine.test.ts` ("paces a
client's OPENs ..."), not by this search. Recheck this if a workload opens more than 32 streams or advances time.

There are no idle/no-op time steps. Exhausting choices with work left fails progress; exceeding
the runaway step guard is a harness error, never a success. This is not general liveness under
unbounded traffic, loss, arbitrary send-promise delays, or interleavings *inside* a JS task.
It does not cover setup races, reauthentication, reordered frames, untrusted peers, reconnection
other than the one resume above, large-message negotiation or WS rejection. Those are outside the
modeled inputs. `formal/relay-mux-ending.tla.ts` checks how one engine ends: a failure, writes that settle late or
never, and a peer that oversteps its credit.

## Broken runs and counterexamples

`broken-*` changes one uniquely matched expression or block in a temporary copy of the engine, or
of the resume adapter when its `mutation.file` names it. Both endpoints load that copy; it imports
the same real codec and engine. The oracle is unchanged. The CLI prints
the full order through the first failure and exits nonzero for a missing or wrong failure. The
unread-END mutation is deliberate evidence that reordering matters: the default schedule passes.
For an unexpected real path, check that its API operations and cost are legal, then play them in
`packages/mux/relay-mux-engine.test.ts` using `pair()`. Do not weaken the rule or change a bound to
discard the path.

Each `broken-*` run must fail with the rule its `mutation.rule` in `check.ts` names; a green CLI
exit means **the expected failure was observed**, not that the mutant was correct.
