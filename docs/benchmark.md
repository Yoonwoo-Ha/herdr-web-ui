# The Ovis benchmark

One command measures how close a tree is to the Ovis we are building toward, so that a change shows as a number
before anyone has to feel it.

```bash
bun scripts/bench/run.ts                      # every dimension
bun scripts/bench/run.ts --only speed,calm    # some of them
bun scripts/bench/run.ts --base ../ovis-main  # speed against another checkout, the two measured in turns
```

It writes `result.json` and `summary.md` into `--out <folder>` (a new folder under the temp directory by default) and
prints both. The result names the commit, the machine, how busy the machine was with other work, and each metric's
median, 95th percentile and sample count. Exit 0 means every dimension asked for ran to its end, 1 that one failed,
and 4 that the machine was busier than the `--max-load` the run was given.

It is a measuring stick, not a gate: nothing in CI runs it yet. [What is stable enough to gate](#noise-and-the-baseline)
is marked from recorded noise.

## Compare typing on both runtimes

Run `bun run check run --build bun scripts/bench/runtime-echo.ts` with both herdr and hc
installed. It opens isolated terminals and uses the same Chromium DOM renderer and echo
sampler for both. Predictive echo is off. The result gives the median and p95 in milliseconds
from keydown to a frame showing Bash’s own echo, after five warmups and 50 measured keys
per runtime. The two runs are sequential. Repeat on an idle machine before interpreting a
difference near a single frame. Network and phone keyboard delays need separate measurements.

## What it measures

The definition lives in code, in [scripts/bench/definition.ts](../scripts/bench/definition.ts): each metric's
procedure, unit, direction, target and reason. This page is the summary.

| Dimension | Question | Metrics | Target |
| --- | --- | --- | --- |
| **Correctness** | Can a message or an approval meant for one conversation reach another? | Wrong-conversation sends, wrong queued sends, the share of plain sends delivered exactly once, wrong approvals; per harness (Codex, Claude Code, Pi, agy) | 0 wrong, 100% delivered |
| **Chat completeness** | How much of a harness's command catalog can be finished in Chat? | The share of built-in commands with an ending Chat knows, and the count Chat sends to the terminal; per harness | 100%, 0 |
| **Speed** | How long do the everyday actions take? | New tab with 2 and with 22 tabs open, tab switch, typing echo, cold first paint, CPU per megabyte of output for the page and for the host; with the DOM and the WebGL2 terminal renderer | 100, 33, 25 and 300 ms; CPU per megabyte is held to the baseline |
| **UI calm** | How much of the resting screen asks for attention? | Banner stack height, rows of chrome above the content, share of accent-coloured pixels, and a screenshot of Chat and Terminal at 1440x900 and 390x844 in light and dark | 0 px, at most 2 rows, at most 2% |

### Correctness

Each harness gets two stand-in programs in one folder, named as the harness and logging every byte they are typed. A
stand-in makes its conversation known the way its harness does: Codex and Claude Code by a session id, Pi by its
session file, agy by the presence lock its process holds open. The bench reads the live sessions as a client does,
changes which conversation a pane runs, waits until the server shows the change, and then sends with what it read
before:

- **switch**: the pane starts a new conversation after the read;
- **resume**: the pane takes up a saved conversation after the read;
- **queue**: a message is queued while the agent works, and the pane starts a new conversation before it goes idle.
  This one is a metric of its own, judged only while its control holds: a queued message with no change of
  conversation must arrive exactly once, every time.

A send counts as wrong when its text reaches a process whose conversation is not the one that was read, at once or
later. What arrived is read from the stand-ins' logs, never from the server's answer, and a line typed into both panes
after each send bounds what had arrived by then. The sends go the way Chat sends for that harness: Codex's name the
selected conversation, the others name only the pane. The result also records the same scenarios with every send
naming its conversation.

Wrong approvals are counted on the approval hub with each harness's own adapter: a card the agent has moved on from is
answered, once with another command asked next and once with the same one, and a card of one pane is answered on
another.

### Chat completeness

The catalog the host builds for an empty home and folder is read with no agent running. A command typed without an
argument has a known ending when it goes as data on the agent's own channel, when its effect is one the host reads
back, when it opens a dialog the catalog names, or when Chat opens a dialog of its own in place of sending it (Earlier
sessions for `/resume`; the pane's model switch for a command whose row names it as its picker, where the harness has
that switch on the scored host). Claude Code's and Antigravity's switch types the agent's own command, which an Ovis
host does only on herdr-core and not on Windows. So such a command counts only where this machine has the herdr-core
the other dimensions start their host on, and ends in the terminal elsewhere, as it does for a PC on herdr. The
result's details record which it was (`typesCommands`). This scores what the catalog declares. It does not run the
commands.

### Speed

A herdr-core and a host process of the run's own serve a bash pane to headless Chromium. The default is 5
warm-ups and 30 timed repetitions. The flood uses 1 warm-up and 15 samples regardless of `--runs`. A time ends when the frame that shows the result has been produced (the start of
the frame after it, on the page's own clock), so the work of drawing that frame is inside the time.

### UI calm

The seeded demo app is opened at rest. Banners and chrome are read from the laid-out elements; the accent share is
counted on the screenshot. Given `--shots-baseline <folder>`, each screenshot is also compared with the baseline's.

## What a number can and cannot claim

- **Stand-ins, not agents.** Correctness runs no model. It shows where the host lets text through, not what a real
  Codex, Claude Code, Pi or agy does with it. A wrong send here means the host typed a message whose sender had read
  another conversation; whether the browser would have stopped it first is not exercised. A stand-in does not end a
  turn the way a real agent does, so the queue scenario is reported as not measured wherever its control fails; a
  valid reading needs the recorded screens and transcripts the host's own queue tests use. A Codex send that names its
  conversation needs Codex's own server, so its delivered share is reported as not measured. Codex's and agy's
  approvals do not pass through the hub and are reported as not measured too.
- **Declared, not observed.** Chat completeness reads the catalog's own description of each command. A catalog entry
  that is wrong makes the score wrong with it.
- **A software GPU.** Check the recorded GPU. Software WebGL2 describes that renderer on that machine. It cannot
  predict a laptop GPU or establish a worst-case bound.
- **One screen each.** UI calm looks at two pages of a seeded demo. It does not see a banner that only a real update,
  a lost connection or a new device would raise.

Whatever v1 does not measure is listed under its dimension with the reason. A scenario or a script that stops fails
its dimension, and what the others measured is still reported, marked as not counted. A dimension that failed, was
skipped or was rejected for load is named so and never counted as meeting a target.

## Measuring

To measure the host over HTTP without a browser, run `bun scripts/bench/host.ts` or
`bun scripts/bench/host.ts ../ovis-main` to compare two checkouts. The script checks the returned panes
after every request. It reports elapsed time and Linux host CPU time per batch of 1, 8, or 24 session
reads with 32 tabs open. It then times each new tab as the Git workspace grows to 64 tabs.

Load can affect timeouts and which observations finish even for count metrics. Report missing observations.
A shared machine also introduces timing variation. Use a paired run to compare speed.

- **Compare speed in pairs.** `--base <tree>` names another checkout, such as the commit a branch left `main` at, set
  up as this one is: its dependencies installed, and the Rust PTY host installed in both or in neither (a run where
  only one side has it fails, since that compares two terminal paths). Both trees are then up at once and take turns
  sample by sample (base, this, this, base, ...) to reduce order effects. The reported difference subtracts the
  two run medians. It can differ from the median of the individual differences. Each side records how many tasks
  were running on the machine as each of its samples began, and a pair whose two sides saw a very different machine
  (the middles of those readings apart by more than half, and by more than three tasks) is marked as not counting.
  A pair with missing load readings also stays out of the noise estimate. Incomplete sample series fail the run.
- **A run alone is an absolute reading.** It is worth comparing only with runs from the same machine in the same
  state. Before each dimension and after the last, while none of its own processes are alive, a run reads how many
  tasks are running (the middle of a second's readings) and records them beside the 1-minute load average, which still
  holds the dimension that just ended. Given `--max-load <n>`, no dimension starts above that many running tasks, and
  the run is marked rejected and exits 4; that is for a machine reserved for the measurement.
- Every scenario runs on a herdr-core or herdr session, a home, a state folder and a browser profile of its own, with
  the account service and telemetry off. It reaches no session, account or server the person at the machine uses, and
  stops what it started by the process it recorded.
- `OVIS_BENCH_COMMIT`, `OVIS_BENCH_SUBJECT` and `OVIS_BENCH_BASE` name the commit when the tree measured is a copy
  with no git history.

## Noise and the baseline

```bash
bun scripts/bench/report.ts run1/result.json run2/result.json ... --baseline scripts/bench/baseline.json
```

The report shows the median of the run medians, their spread, and the median of the per-run p95 values.
Use at least two distinct runs. Keep the revision, machine, OS, Bun version, load policy, dimensions, sample counts
and measured metrics fixed. An error, rejection or change in measured coverage prevents a baseline.

For a paired noise estimate, start with two clean Git checkouts of the same revision. A comparison of different
revisions still produces a run summary. Its differences include the change under test, so they cannot estimate
repeatability. The largest absolute difference observed in steady pairs is descriptive. More runs could exceed it.

A paired metric needs at least two steady pairs, all within 10%. A change from zero has no percentage and makes
that metric noisy. Without pairs the range of run medians must stay within 10% of their median or within 0.05
units. Counts must stay fixed. The `stable` label describes repeatability only. A repeatable wrong send still fails
the correctness target.

The recorded baseline is `scripts/bench/baseline.json`. Its `commit`, `machine` and `runs` say what it was measured
on; its times are that machine's, so compare a change in pairs against its own base and read the baseline for the
counts, the shares and the gate marks.

## Toolchain experiments

See [the toolchain measurements](toolchain-benchmark.md) for the separate installer, type guard and TLA-ts checks.

## Runtime quality counts

The [usage report](../scripts/telemetry-report.ts) groups reported answers and delivered or
opened alerts by runtime over seven finished days. Over the last 28 finished days it also
counts changes in either direction between consecutive days on the same installation.
Gaps, days without a runtime and the current day are excluded from the change counts. A change can come from a manual switch. The report
cannot tell whether a move succeeded or why someone went back.

For a local diagnostic run, start the host with `OVIS_RUNTIME_METRICS=1`. The normal telemetry
switch, notice and environment opt-outs still apply. This adds a `runtime.quality` line to the
host log at most once per minute and on shutdown when there is activity. Each counter stops at
9,999 per interval. The diagnostics contain only the runtime and counts of launch outcomes,
submit receipts, model requests directed to Terminal, and move commits, rollbacks and errors
during execution. An accepted submit can be queued. A commit records the handoff before restart.
Repeated model reads count separately. No new data goes to the telemetry service.
