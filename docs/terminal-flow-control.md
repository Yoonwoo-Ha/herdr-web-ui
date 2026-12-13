# Terminal output control

The Rust PTY host (`crates/pty-sidecar`) stops reading the pty on a pause frame. A PTY host must be
able to stop reading child output: Bun.Terminal has no output `pause()`/`resume()` (its `drain`
concerns input written to the terminal), so it cannot replace the host. Do not substitute `unref()`
or suspending the whole attach process: input, including Ctrl+C, must remain live while output is
paused.

## Implemented behavior

The limits named below are constants in `apps/host/terminal/output-window.ts` unless another file is named.

1. The browser attaches with `flow_control: "ack"`. Each subscription gets a fresh `stream_id`; each
   `pty-data.flow.offset` counts cumulative UTF-8 payload bytes, including the initial replay. On
   herdr-core, output that follows a frame closely goes out with the next one, up to a frame size,
   and a chunk after a quiet spell goes out at once, so typing echo waits for nothing
   (`ATTACH_STREAM_COALESCE_MS` and `ATTACH_FRAME_BYTES` in `apps/host/core/attach-batch.ts`). A frame's
   envelope counts against the transport budget but not against the flow window.
2. Only the terminal's parse callback sends `pty-ack` (`outputAcknowledgement` in `apps/web/src/lib/ws.ts`).
   An ACK acknowledges parsing, not painting. Callbacks capture both the connection and the pane
   subscription, so a stale callback cannot acknowledge a new attach. ACKs are never queued while
   disconnected.
3. At `OUTPUT_HIGH_BYTES` outstanding, PTY reads pause. They resume when every remaining consumer is
   below `OUTPUT_LOW_BYTES` and its transport queue has room. Input and resize remain available
   while output is paused.
4. A slow client never holds its peers for long. A client whose ACKs stand still past
   `OUTPUT_STALL_MS` (plus the time its oldest unacknowledged frame needs to cross a
   `OUTPUT_JOIN_BYTES_PER_SECOND` link) is closed with code 4008 and removed from all attachments.
   An ACK that moves restarts that clock, but one client may hold the PTY paused for at most
   `OUTPUT_PAUSE_MAX_MS` in a row. A herdr-core pane's only viewer holds back no peer, so it gets
   `OUTPUT_PAUSE_ALONE_MAX_MS` and is held rather than closed when its ACKs stand still; once a
   second viewer shares the pane, a held viewer is closed with 4008 at the next check. hc keeps the
   screen and repaints it when credit returns to a viewer whose queue it dropped; the output it
   skipped is missing from that viewer's scrollback. A late joiner gets
   a budget sized to its replay frame as serialized, at most `OUTPUT_JOIN_MAX_MS`, and never pauses
   the PTY the other clients share. The WebSocket send queue counts against a pane only while that
   pane has more than the low watermark of its own outstanding, so a quiet split pane is never
   paused or closed for its neighbour's backlog. `OUTPUT_HARD_BYTES` bounds both the payload per
   ACK subscription and the WebSocket transport, JSON escaping included; it also covers pipe data
   already read when a pause arrives.
5. The browser shows an overload notice and a Reconnect button, and does not automatically reconnect
   into another overload. The button attaches the selected pane again in place with a fresh
   terminal; switching panes also reconnects. One exception: a 4008 that came while the page was
   hidden, or just after it was shown again, is the page's freeze rather than a slow device, so the
   pane attaches again by itself once. A 4008 while the page stays in use is final. A new attach
   waits for the retiring process to release herdr's attach slot. The original herdr pane is not
   killed.
6. The server reads the host's final output before it reports the process's exit, and ending a
   paused host releases what it held.

`send() === -1` means Bun already queued the frame; resending would duplicate terminal bytes. A
failed delivery stops the connection. Duplicate, stale or out-of-order ACKs cannot release
additional credit; future or non-integer offsets in the active subscription receive `invalid_ack`.
Observers can ACK but still cannot type or resize. Clients without `flow_control` keep wire
compatibility and the transport cap, but have no parse credit.

The browser parses every byte as it comes, but does not draw every animation frame of a flood: a
run of frames that each followed a large output paces the next draw by what drawing cost
(`apps/web/src/lib/ghostty/drawPace.ts`). A key the user types ends the pause at once, and a scroll, resize
or selection is drawn in the next frame. ACKs follow parsing, so the pause never holds the stream
back. On a herdr-core stream the screen is read for a masked prompt on a throttle while no prompt
has been seen; any key, paste, composition or press on the page, and a dropped connection, first
runs a read still waiting, so nothing typed is judged on an older screen than the one parsed
(`throttledReads` in `apps/web/src/lib/secretScreen.ts`).

The replay tail (`MAX_REPLAY_BYTES` in `apps/host/core/terminal-process.ts`) is half the high
watermark, so a join does not block the joiner's window by itself. It avoids splitting a code
point. It is a stream tail, not a serialized terminal snapshot: arbitrary ANSI state cannot be
reconstructed reliably from every possible tail. Overload does not silently discard chunks and
continue displaying a supposedly complete live stream.

`apps/host/pty/session.test.ts` checks the PTY host: a final burst delivered whole before the exit
code, reads paused and resumed without loss, and cleanup when the last client leaves while output
is paused. `apps/host/output.contract.test.ts` and `scripts/output-browser-qa.ts` check these rules on
real herdr traffic in owned `ovis-test-*` workspaces.

## Compression

An app offers `compress: "zstd"` on each `attach`. A server that knows the offer keeps one zstd
stream per attachment stream, that is per client, pane and `stream_id`, and sends a frame of
`TERMINAL_ZSTD_MIN_BYTES` or more as `zstd` (base64) with an empty `data` (`apps/host/terminal/output-zstd.ts`,
`packages/protocol/terminal-zstd.ts`). Each frame is flushed, so it decodes on arrival, while later frames
still refer back to everything before them. The app decodes synchronously in the WebSocket message
handler, before any listener sees the frame, so an exit or a geometry after it keeps its order. A
new `stream_id` starts a new stream on both ends. Each compressed frame must decode to exactly the
bytes its `flow.offset` moved by; one that does not drops the connection, and the reconnect attaches
with a fresh replay. An older app never offers and an older server ignores the offer: both keep
plain `data`.

It is end to end above the transport: the relay carries the same JSON frame as the direct path,
inside the Noise encryption (compressed first, then sealed), and a PC that forwards a remote PC's
pane passes the offer and the frames through. Flow credit and `flow.offset` still count the UTF-8
payload; the transport budget and the stall clock use the frame as sent.

Compressing before encrypting can leak through sizes (CRIME/BREACH) when a secret and data an
attacker chooses share a context and an observer sees each frame's size. Here a context is one
viewer's stream of one pane, never shared across panes or clients. Input (keys, secrets typed into
masked prompts) is never compressed, a masked prompt does not echo, and keystroke-sized frames stay
uncompressed. The remaining exposure is a secret printed into a pane: it stays in that viewer's
compression context until the window has moved past it, so someone who can make the same pane
print chosen guesses in that span and who sees that viewer's frame sizes (the relay, or the network
on a direct path) could learn from which guesses compress better. SSH's compression has the same
exposure for the same terminal output.

## Browser output

The socket checks each decompressed frame's byte count before it notifies listeners. The pane
receives those bytes directly. Other socket listeners can still read the same text through
`message.data`. The socket decodes it on first access.

When both parsers are between sequences and no picture is pending, the terminal can pass ASCII
text and complete, unhooked CSI sequences straight to libghostty. A partial sequence, Unicode,
a private mode or a registered hook takes the usual parser path. Both paths use the same write
queue and acknowledge output after parsing.

### Output benchmark

Chromium 157 on Linux, DOM renderer, compared with `b0fac6fd59`. Each entry is the median and
range of 32 runs after four warmups. Both builds ran in the same browser in alternating order.
The CPU metric uses renderer main-thread time per decimal MB of uncompressed text. The gap is
the longest interval between animation callbacks in each run.

| Output | CPU before | CPU after | Gap before, ms | Gap after, ms |
| --- | ---: | ---: | ---: | ---: |
| `seq 1 200000`, ms/MB | 41.74 (36.66–52.69) | 38.45 (35.76–47.38) | 31.25 (29.10–34.00) | 31.70 (29.80–38.50) |
| Styled redraw, ms/MB | 28.08 (25.72–36.77) | 26.79 (22.82–32.15) | 21.60 (20.00–23.60) | 20.60 (19.40–23.20) |
| 32 one-byte echoes, ms total | 30.15 (24.61–41.39) | 30.49 (21.34–40.48) | 16.80 (16.70–21.10) | 16.80 (16.70–17.00) |

The new path used less CPU in 28 of 32 sequence runs. The median gap on that workload grew by
0.45 ms, the 95th percentile rose from 33.90 to 34.20 ms, and the maximum rose from 34.00 to
38.50 ms. The median gap shrank by 1 ms on redraws. Redraw CPU and echo results varied too much
to call a speedup.
Separate profiles showed zstd decompression and WASM parsing still taking much of the sequence
work. The echo profile showed row reads and painting.

Build the baseline with `bun scripts/demo-build.ts /tmp/pty-before` at the commit above, then run
`OVIS_TEST_RENDERER=dom bun scripts/pty-output-bench.ts /tmp/pty-before` on the candidate.
Set `PTY_PROFILE=1` for a separate sampling run. The demo sends 40 KiB chunks through the host
compressor before timing and replays them through the page's socket. It checks the final text,
marker and write count on every run. Timing includes the demo probe and excludes compression,
network delay and keyboard input.
