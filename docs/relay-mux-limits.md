# Relay mux flight and memory limits

Ovis Mux v1 has two independent limits: DATA credit, returned when the consumer
reads a body or accepts a complete WS message, and protected-wire flight,
released only by an authenticated cumulative RECEIVED. A successful local send
does not release either limit.

These are pre-release v1 policy changes. Both endpoints use
`packages/mux/relay-mux-engine.ts`; WELCOME validates the fixed HTTP window from
`packages/mux/relay-mux.ts`. An old WELCOME window is refused as `protocol_error`,
not silently interpreted with new credit. No deployed protocol is migrated.

| Limit | Per direction |
| --- | ---: |
| HTTP DATA credit per stream | 320 KiB |
| WS DATA credit / maximum message | 1 MiB |
| Maximum message to a phone that offered `large-ws-messages` | 3 MiB |
| Plaintext frame / HTTP DATA payload | 16,384 / 16,376 bytes |
| Bulk protected-wire flight, across streams | 384 KiB |
| Ordinary flight, including bulk | 408 KiB |
| Control flight | 16 KiB |
| Combined non-RECEIVED flight | 424 KiB |
| Aggregate inbound reservations per endpoint | 12 MiB |

The 24 KiB difference between ordinary and bulk flight remains reserved for
interactive traffic, large enough for one maximum binary or base64 record plus
supported routing overhead. The scheduler still chooses four interactive frames
per bulk turn, round-robins within each class, and rechecks after every frame.
Control gets at most eight consecutive turns when ordinary work is eligible.
RECEIVED bypasses flight credit and is coalesced, preventing receipt deadlock.
SESSION_ERROR, the last frame of a session, bypasses it too: a peer that acknowledged nothing yet is
still told why the session ended.

## Why these values

At 50 ms RTT, 5 decimal MB/s needs at least 250,000 bytes in flight before
serialization and protocol costs. The former bulk allowance admitted only one
16,408-byte protected binary record. Raising only that allowance would leave
the former HTTP-credit limit as the next bottleneck.

A 384 KiB bulk allowance fits 23 full binary records or 17 base64 records.
A 320 KiB HTTP window fits 20 full DATA payloads. The deterministic 100 Mbit/s
FIFO benchmark delivers a 64 MiB response at 6.365 MB/s in binary and 5.358 MB/s
with base64 wire costs at 50 ms RTT. Terminal echo p95 is respectively 1.024x
and 1.032x idle. We keep the 16 KiB frame size: larger records would increase
the time before the scheduler can select interactive traffic.

The window is not a universal latency promise. Already submitted bulk records
cannot be preempted on an ordered carrier. The aggregate bulk serialization bound
is `393216 / link_bytes_per_second`: 31.46 ms at 100 Mbit/s, but 12 seconds at
32 KiB/s. With a zero-propagation-RTT link, an idle tiny echo takes almost no
time; a 1.5x ratio is not achievable by a saturated FIFO with bulk ahead of it.
The benchmark reports that case rather than hiding it with an idle-latency floor.
The acceptance ratio applies at 50 ms RTT on the specified 100 Mbit/s link.

## Bounded storage and malicious peers

Every stream reserves its receive window before admission. Both roles refuse a
stream that would exceed 12 MiB, even if the peer ignores the advertised stream
counts. Thirty-two HTTP streams fit (10 MiB); with eight WS streams, twelve HTTP
streams fit (11.75 MiB), and another HTTP stream is refused before dispatch.
Reservations remain charged during asynchronous cleanup. A WS rejection changes
its 1 MiB reservation to the smaller HTTP reservation.

A phone offers the `large-ws-messages` feature in HELLO (it is never selected in
WELCOME, and the v1 limits stay exact); a PC that reads it sends that phone WS
messages up to 3 MiB, such as a large session's snapshot: the 4 MiB outgoing
queue then still holds the 1 MiB a PC's core sends behind one. Such a message cannot wait for the 1 MiB window: its receiver reserves
its whole size against the same 12 MiB bound when its START arrives, credits
each fragment as it is copied in, and releases the reservation once the message
is handed over. One that does not fit closes its WS with 1009; the session goes
on. Inbound payload stays within reservations, so the bound below holds as is.

The shell queues up to 64 HTTP requests when local stream admission is full.
Requests resume in order after a stream retires and releases its reservation.
Waiting longer than 30 seconds, exceeding the queue bound, losing the carrier,
or closing the transport fails the request explicitly; caller cancellation removes
it immediately. Queued requests never cross a reconnect. Pane attachments share
one WS per visited PC, not one per pane, but media-heavy Markdown can still exhaust
the remaining HTTP slots.

Inbound DATA above granted credit is `SESSION_ERROR flow_control_error` followed
by carrier close 4000 on both client and server. Excess admissions use RESET
`refused`; outgoing producer/metadata overruns retain `resource_exhausted`.
The frame cap, frame/open token buckets, request ceiling, and WS-message ceiling
remain enforced independently.

Each HTTP inbound queue is at most 320 KiB; each WS inbound payload is at most
1 MiB, plus the reservations of any large messages (`large-ws-messages`, up to
3 MiB each) it holds, all within the 12 MiB bound. Outgoing payload is at most 4 MiB across streams, with nonterminal streams
sharing at most 3 MiB. Metadata is at most 1 MiB and queued control is at most
64 KiB. Even double-counting inbound reservations and their admitted payload,
the mux accounting bound per endpoint/channel is:

```text
2 * 12 MiB + 4 MiB + 1 MiB + 64 KiB + 424 KiB
= 30,908,416 bytes = 29.4765625 MiB < 32 MiB
```

The server adapter charges source chunks against the remaining 32 MiB session
budget. As in the original mux contract, this bounds counted payload/queues,
not JavaScript heap overhead, retained backing stores, crypto scratch, browser
socket buffers, or whole-file blobs owned by the application.

## Resume buffer

A session that can be resumed ([Resuming a session](relay.md#resuming-a-session)) keeps a copy of
every counted frame it has sent until the peer acknowledges it, so it can send again what the peer
didn't get. The protected-wire flight above bounds those copies from above: the engine submits a
frame only while unacknowledged flight stays within 424 KiB, and it charges each frame its
protected-wire cost plus the routing overhead, never less than the frame's encoded length. So the
copies hold at most 424 KiB of encoded frames per direction. `RECEIVED` isn't counted or copied. The
resume adapter checks its copies itself, in encoded frame bytes and in frames: over 424 KiB or over
8,190 frames, it turns resume off for that session, and a lost carrier then ends the session as it
did before; it never drops a frame quietly.

While a session is suspended, output keeps going into the queues that hold it for any slow client:
the 4 MiB outgoing mux queue, and per terminal the PC's output limits
([terminal flow control](terminal-flow-control.md)). The core stops a viewer when its pending output
plus the next write would pass 1 MiB, or when its socket backlog reaches 1 MiB; the progress and
stall checks can stop it sooner. It then asks for a `4008` close. On a device away for a resume, the
virtual socket resets that stream with `upstream_lost` instead, which the device reads after its
resume as a lost connection (`1006`) and attaches again from. That 1 MiB isn't the virtual socket's own cap: its send
check allows 1 MiB plus a 64 MiB allowance for one large reply, within the mux limits above. Nothing
else grows. Live and suspended sessions share the PC's session limits: up to 4 chosen sessions per
device, whose oldest gives way, plus up to 3 racing carriers per device not chosen yet, and 8 in
all. Past 8, a device already at its 4 still gets in, since its own oldest gives way; any other
newcomer first takes the place of a suspended session, oldest first, and is refused only when none
is left.
Per session, the PC also keeps the resume secret (32 bytes), a second candidate between an accepted
resume and its confirmation (at most until the window ends), two 32-byte MAC keys per candidate, the
16-byte session id, and the last request and answer (about 250 and 190 bytes) while a carrier is
unconfirmed. The accounting bound above doesn't change.

None of these limits move for resume: no frame type, window, flight cap or credit rule is edited.

## Reproduce

```sh
# Credit, fairness, isolation, deadlock and property tests.
bun test packages/mux/relay-mux-engine.test.ts packages/mux/relay-mux-engine.property.test.ts
```

The carrier accepts sends immediately, then serializes protected-wire byte costs
at 100 Mbit/s and injects half the RTT in each direction. Echoes are offered every
37 ms independently of replies, avoiding coordinated omission. The run checks
every byte of the 64 MiB body and records peak accounting. It exercises real mux
engines, not a formula standing in for the scheduler. Encryption CPU, relay
hosting, and physical WebSocket framing are outside this performance model;
the separate relay e2e exercises the real encrypted path.
