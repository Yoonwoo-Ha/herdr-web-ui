# Verify terminal attach and join

This explorer checks what a viewer receives when it joins a shared terminal. Native herdr
on Unix can repaint a truncated replay. The hc run records the limit of a backend without
that repaint; it does not weaken the CLI check.

```sh
bun .claude/skills/verify-attach-join/check.ts --list
bun .claude/skills/verify-attach-join/check.ts mixed
bun .claude/skills/verify-attach-join/check.ts limit-hc-truncated-replay
bun .claude/skills/verify-attach-join/check.ts        # every run against its expected verdict
bun test scripts/verify-attach-join.test.ts
```

## What runs

Each schedule starts with fresh clients, registry, output windows, processes, clock and promises.
`load.ts` compiles the checkout's `server/core/{terminals,terminal-process,attach-batch}.ts`
in memory. It supplies an explicit import table and a local clock; a new unknown import fails,
not falls back to the host. The native PTY is a fake. On hc the **real** `CoreAttachSession`
runs over an in-memory channel. Snapshot lookup, command discovery and the conversation monitor
do not contact a service. Connection state, frame encoding, ACK accounting, batching, replay
truncation and the PTY's data/exit handlers are production code. Mutants change the source
string **before** compilation, not the observed result; a missing or ambiguous edit site fails.

| Rule | What the explorer checks |
| --- | --- |
| ReplayBeforeLive (ATT-3/4) | `^` and `~` each identify one input byte, absent from the handshake and replacement paint. At join, all eligible pre-join bytes must be in at most one replay and no live frame. Afterwards the viewer's bytes must be an ordered prefix, complete at quiescence while subscribed. An empty history needs no replay. Native startup bytes still held back from the old viewer aren't replay yet; hc's received bytes **must** flush into replay even when the old viewer hadn't received them before join. |
| RecoveringBeforeReplay (ATT-7) | The old viewer saw a ready stream end. Until its next positive readiness, the newcomer's `output-recovering` frame must have a lower frame index than its replay. A current screen needs no such notice. |
| TruncatedReplayRepainted (ATT-5) | X paints a unique title in row one; Y overwrites **only row two** until the replay is cut. B joins on the same grid, with no screen cached. Once ready and all fair timers have run, B must have received the title. A full first paint from a replacement also counts. The CLI fixture answers winch with the full screen; the hc channel never invents such an answer. |
| OnePtyPerPane (ATT-17) | Count starts and overlapping live processes at the fake host/channel. A second start for the creation pair requires last-viewer detach. Both waiters must see a constructor failure. The explorer also reads the registry's attachment map: the pane must be absent after failure and present after retry or successful creation with a surviving viewer. |
| OnlyDriverResizes (ATT-18) | Observe the **actual** spawn and resize grids: A asks for 80×24, B for 32×12, the pane is 90×25, an explicit resize is 66×33. An observer or keep-size attach must not adopt B's viewport. A watch resize never reaches the PTY. `keep_size` is not a permanent role: an explicit interact-mode resize claims the grid, even while lookup is pending. |

## Bounds and scheduling

`graphs` in `explore.ts` specifies the event alphabet and precedence for each run. The search
visits **all linear extensions** of each stated graph, not random shuffles. Closures, pending
promises and client identities can't be restored from a value snapshot, so each order is replayed
from the start. No merging of apparently identical states. Counts below are **executions**, not
distinct heap states. The cuts between steps are external events: the microtasks from the previous
event drain before the next. A pending lookup stays pending until `resolve`; the existing-attach
path from membership through replay doesn't yield to a new socket frame. A timer step fires the
earliest outstanding timer (or does nothing if none); at the end timers run to quiescence.
The fixed A join in stream runs, microtask drains and the final fair drain aren't counted in depth.

One pane, two clients. Each lettered event is used once in its graph. Unordered events below
can occur on either side of each other:

- **create:** A and B attach, the lookup opens, and one client resizes then detaches after
  its own request (including while creation is pending). Both choices of actor; B is either
  observe or interact/keep-size. Both backends. **failure:** both attach before the failing
  lookup completes, then A retries. It is the constructor, not the snapshot, that throws.
- **stream:** A already attached; B joins, X then Y arrive, and one timer may fire.
  **recovery:** X precedes exit → lookup reply → replacement paint; B and the timer are free.
- **repaint:** X precedes the tail-filling Y; B and the timer are free. **repaint-recovery:**
  Y precedes exit → lookup reply → replacement paint. **repaint-held:** same order, but a
  CLI takeover diagnostic and nonzero exit put the attachment on hold; the retry timer,
  not a lookup, starts the replacement, whose paint can still wait for its hold timer.
- **mixed:** on either backend, B joins → one resize (A or B) → B detaches. Independently,
  X precedes exit → reply → replacement paint. Y follows X on the original stream or after
  the replacement paint, never from a dead process. The timer is free. A stays subscribed;
  B needn't get bytes still batched when it left, but cannot receive anything after leaving.
- **pressure:** X sends a 96 KiB frame; a socket backlog at the high watermark and a later ACK
  plus drain must pause then resume the native PTY. B and the timer are free. Run each order
  with neither viewer, only A, or only B offering zstd. Check which viewer actually received
  compressed output, then compare the decoded terminal bytes. Each viewer uses its own
  `ptyFrameText()` reader; ACK offsets count the uncompressed payload, not the base64 length.

These are scenario bounds, **not** all combinations of arbitrary frames up to depth nine.
The suite does not cover Windows mirroring, role changes mid-request, malicious clients, arbitrary
ANSI/UTF-8 splitting, repeated restarts or the optional stale-session timer invariant. It tests
the CLI bridge's response to a modeled SIGWINCH redraw, not a particular terminal program or
operating system. Each payload is one logical chunk.

## Measured results

Production baseline `bf2884d408` (origin/main at the merge), Bun 1.4.4 on Linux. Wall time includes compiling the selected
source, excludes CLI startup. Depth is the maximum number of scheduled events reached. Searches
stop at the first violation and print the executed prefix; it need not be a shortest path.

| Run | Bound (above) | Executions | Depth | Wall, ms | Verdict |
| --- | --- | ---: | ---: | ---: | --- |
| create | create | 160 | 5 | 204 | holds |
| failure | failure | 4 | 4 | 184 | holds |
| stream | stream | 24 | 4 | 192 | holds |
| recovery | recovery | 60 | 6 | 191 | holds |
| repaint | repaint, CLI | 12 | 4 | 214 | holds |
| limit-hc-truncated-replay | repaint, hc | 6 | 4 | 219 | ATT-5 breaks as expected (hc limit) |
| repaint-recovery | repaint-recovery | 84 | 7 | 498 | holds |
| repaint-held | repaint-held, CLI | 42 | 7 | 545 | holds |
| mixed | mixed | 4,032 | 9 | 955 | holds |
| pressure | pressure, CLI | 60 | 5 | 276 | holds |
| broken-late-flush | stream | 13 | 4 | 209 | ATT-3/4: member added before flush |
| broken-no-recovering | recovery | 10 | 6 | 237 | ATT-7: marker missing |
| broken-no-repaint | repaint, CLI | 6 | 4 | 222 | ATT-5: no full draw |
| broken-two-spawns | create | 1 | 3 | 206 | ATT-17: two live processes |
| broken-placeholder | failure | 1 | 3 | 189 | ATT-17: failed constructor left a placeholder |
| broken-observer-grid | create | 6 | 5 | 168 | ATT-18: spawn used B's width |
| broken-keep-size | create | 41 | 5 | 191 | ATT-18: passive join changed grid |

## What it has found

**hc truncated replay (documented limit).** A opens the pane. The program draws a title on
row one, then updates only row two until the title falls outside the 128 KiB replay tail.
B opens the same pane. The title is still on A's screen, but B receives only the tail.
The repaint timer fires; `CoreAttachSession.winch()` does nothing by design, because a
same-size resize could take control of the grid from its current operator. The tail alone
cannot reconstruct a row it never draws.

`limit-hc-truncated-replay` exits 0 only when `TruncatedReplayRepainted` breaks as expected.
Closing this limit requires hc to provide a repaint or a fresh first paint for a joiner.
If hc adds that capability, the unexpected pass prompts moving this case into the passing
runs. `repaint` already requires ATT-5 to hold on the CLI PTY path, where SIGWINCH requests
a full draw. `repaint-recovery` also requires it to hold when a replacement stream supplies
a fresh first paint.

## Updating the pins

For a new trace, check whether the fake could produce those events on that backend, then replay
it against the direct registry fixture. Don't accept a new failure merely by changing its verdict.
When pinned code changes, the pin test prints the procedure: inspect the changed AST slices,
adjust the event boundaries or fakes if needed, rerun the original and every broken copy, then
`bun scripts/verify-attach-join.ts --record`. Commit the reviewed `pins.json` with the change.
