# Additional use of Bun, TypeScript and TLA-ts

Measured on 2026-12-20 KST against `b428ed1c7039e54bda77f5adbb650c6678cffc8f` on
`origin/main`. Both sides used Bun 1.5.0 (9749a871a), TypeScript 7.1.2 and the same dependency
tree. The formal checks used Node 22.23.3 and the separately locked `tla@0.0.22`.

## Results

Elapsed time fell for the local install step and one test of the repository's import rules.
The import guard is a [separate experiment](https://github.com/ovis-sh/ovis/pull/7145) at `8fc8695e44e966100d1bddd7231995e997678524`.
The installer and formal checks can be used independently of that change.
The size of the change varied with load. Neither measurement covers typing, rendering, network time,
a full CI job or the historical switch of compiler versions.

| Workload | Run | Base median | Changed median | Median paired change | Faster pairs | Same-code control |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Install pinned hc | 1 | 41.55 ms | 29.99 ms | −25.45% | 18/24 | −1.44% |
| Install pinned hc | 2 | 20.07 ms | 15.71 ms | −21.47% | 24/24 | −3.17% |
| Check legacy type imports | 1 | 3,218.62 ms | 1,366.02 ms | −58.06% | 12/12 | +0.13% |
| Check legacy type imports | 2 | 7,653.05 ms | 6,155.59 ms | −29.56% | 10/12 | −1.27% |

[Run 1](benchmarks/toolchain-1.jsonl) and [run 2](benchmarks/toolchain-2.jsonl) include warm-ups,
order, load readings, all timings and code hashes. The table uses the median of `100 × (B / A − 1)`
over pairs. Dividing the two columns of medians gives a different statistic. The same-code control
runs A on both sides for 12 install pairs and 6 guard pairs. Each series warms each side once and
alternates AB and BA. The filesystem cache stays warm. No measured pairs were dropped.

Both runs used shared Linux x64 VM capacity (Ryzen 9 9950X, 14 reported CPUs, 12 available, 94 GiB).
Other jobs could overlap. In run 2 the guard saw 2–56 runnable tasks. The slowest relative guard
pair regressed by 39.2%, and an install pair in run 1 regressed by 77.7%. Across the two runs the
median change was negative in both orderings for both tasks. As a sensitivity check, keeping only
pairs within the product benchmark's load tolerance leaves 21 and 23 install pairs (−29.2%, −21.3%)
and 12 and 9 guard pairs (−58.1%, −35.2%). These shared-machine observations do not establish a
minimum speedup.

### CPU cost

The parallel test trades processor time for elapsed time. The raw `cpuMs` in run 2 suggested a
189% increase. That comparison is unreliable. The main parser normally exits with its parent,
while the extra workers explicitly close and wait for their compiler children. Linux can charge
those children differently. In a [separate check](benchmarks/toolchain-cpu.jsonl) both test files
closed the main compiler in `afterAll`. Each side ran once to warm up (row −1), then eight
alternating pairs ran on the same source tree. Median reported CPU was 7.25 s versus 8.87 s
(+24.0% by paired change, higher in 7/8 pairs). Elapsed time fell in 8/8 pairs (−55.0%).
This is one test on a multicore machine. Parallel CI throughput, peak memory and performance
on small machines remain open.

The standalone harness now reports CPU only with `--cpu`. A [replication in the clean temporary
checkout](benchmarks/toolchain-cpu-2.jsonl) used the same shutdown hook and 8 more pairs. Reported
CPU rose in all 8 (6.23 s to 7.93 s, +27.3% by paired change). Elapsed time fell in all 8
(4.65 s to 1.98 s, −56.1%). Both checks use Bun's subprocess CPU accounting, which depends on
OS process accounting. They do not measure total machine consumption.

### What ran

- The Settings installer previously decompressed to a temporary tar file and spawned system tar.
  It now asks `Bun.Archive` to extract the exact `herdr-core` member and verifies a single regular
  file. Each sample uses a fresh home and a local response with the same 3,407,044-byte Linux
  release. Timing covers response consumption, the pinned checksum, unpacking, both version checks
  and installation. After timing, the harness checks identical executable hashes, mode 0755 and undo.
  The macOS and ARM archives remain unmeasured.
- The runtime type guard previously parsed the repository sequentially. The candidate shares the workspace
  scanner's Bun workers and native TypeScript 7.1 parsers, with up to four concurrent partitions.
  The timed unit is a fresh `bun test` invocation of the one guard including startup and teardown.
  Both variants read the same temporary checkout containing the two installers and tests. Run 2
  additionally compared the ordered imports outside timing. All 12,963 entries across 2,728 input
  files matched, including source location and computed loads. The scanner also handles escaped
  `require` identifiers that the former keyword prefilter could miss.
- An exploratory sequential parser run on the earlier `c2cc11940c` tree checked 2,141 files and
  matched 11,108 imports in all four variants. Ordinary parsing took 2.53 and 2.24 seconds.
  Batching 16 source strings took 3.55 and 3.04 seconds, batching paths took 3.30 and 3.16 seconds,
  and individual file-path requests took 2.47 and 2.27 seconds. Two observations per variant only
  supported screening. These alternatives were left out of the patch.

## Formal coverage

The new [output deadlines model](../formal/output-deadlines.tla.ts) explores 13 distinct states
(21 generated, depth 4, 4/4 exports). It checks one byte of progress, a repeated ACK, a previous
stream's ACK, or no ACK, then probes one millisecond before or exactly at the expected deadline.
It checks a shared pane and a lone viewer after one high-water write with no extra wire delay.
The existing model retains join, wire and buffering checks. Time to check different state spaces
would measure different work.

[All 18 outcomes](benchmarks/output-mutations.jsonl) compare the two models against the same
unchanged control and eight deliberately changed copies of `apps/host/terminal/output-window.ts`.
Each row below changes only the named condition. A detection requires an invariant violation.
Both models passed the unchanged copy.

| Change to production logic in the temporary copy | Existing output model | Deadline model |
| --- | --- | --- |
| Stall one millisecond early or late (two cases) | 0/2 | 2/2 |
| Pause limit one millisecond early or late (two cases) | 0/2 | 2/2 |
| Apply shared stall policy to the only viewer | 0/1 | 1/1 |
| Restart the total pause on ACK progress | 0/1 | 1/1 |
| Treat a duplicate ACK as progress | 0/1 | 1/1 |
| Stop only above the hard byte limit | 1/1 | 0/1 |

Together the models detected all eight. Seven cases deliberately target the new checks. This is
a regression test of those boundaries, with no estimate of general defect detection. Early scratch
layouts failed in the checker's strip-only mode. Those compilation failures counted as no evidence.
The successful run kept the checkout layout, both model imports and the production dependencies.

The full verification ran 13 ComposerLease configurations, 14 PendingLease configurations and
10 TypeScript models. This includes expected counterexamples and 8,892,056 distinct states in
the main PendingLease configuration. The runner now rejects out-of-order, duplicate or extra
results and successful TypeScript reports without positive state and complete export counts.

## Benchmark audit

| Risk | Finding and response |
| --- | --- |
| Flawed benchmark | A nonzero change from zero could disappear among defined percentages. The gate now treats that change as noisy. A partial speed sample series fails. |
| Misleading benchmark | Worst observed pair differences cannot bound future noise. The product report describes run medians and repeatability separately from target attainment. |
| Biased benchmark | Alternating order reduces order bias. Shared machines, warm caches, a single release and a deadline-heavy mutation set limit external validity. |
| Invalid benchmark | The old aggregator could accept partial numbers from failed dimensions, one run, or a pair without load data. The report rejects incomplete runs and requires two steady pairs for a paired gate. |
| Benchmark contamination | No training or model inference participates. The main reuse risks here are caches, fixture choices and mistaking different code for same-code noise. The speed noise baseline now requires clean checkouts of the same revision. |
| Cherry-picking | Inconsistent metric coverage used to silently drop rows. Baselines now reject it. The tables retain both repetitions, regressions and the unsuccessful parser experiment. |
| Apples-to-oranges comparison | The old report could combine Bun versions, operating systems, memory sizes and sample plans. These must now agree. A/B comparisons remain available as individual run summaries. |

PR #7119's approximate lint, typecheck and PC-row timings lack paired observations and cache information
in its commit message. Its old and new typecheck paths also differ in declaration emission. They are
historical context only. The checked-in product baseline predates Bun 1.5. It was left intact. The
audit covered the shared report and speed sampler plus this experiment. It did not rerun every browser
and PTY scenario or audit every historical measurement.

## Validation

The first `check fast` flagged the benchmark's embedded legacy path. Moving the equivalence check
to a typed test fixture preserved the import digest and left the rule in place. The combined
`bun run check fast` passed all eight steps with 30,720 unit tests passed, 0 failed and 137 skipped
across 1,472 files. The targeted tests also exercised launches, resume reports and the runtime move
install contract. Two Chat runs produced a baseline and passing the same result twice was refused.
A Chromium smoke test with `--only speed --runs 2 --base "$PWD"` collected all 14 DOM and WebGL2
pairs. These checks verify the harness. Their elapsed times do not enter the performance estimates.

## Reproduce

On a Linux x64 test VM with the pinned toolchain and Git history, run from the changed checkout.
The harness clones the trusted base locally into a temporary folder, checks the manifests, shares
installed dependencies, and overlays the installer and optionally the candidate guard and scanner. The network fetch
finishes before timing.

```bash
bun install --frozen-lockfile
curl -fsSL https://releases.herdr.dev/core/0.1.23/herdr-core-linux-x86_64.tar.gz -o node_modules/hc.tar.gz
bun scripts/bench/toolchain.ts b428ed1c7039e54bda77f5adbb650c6678cffc8f node_modules/hc.tar.gz
bun run verify:tla --full
```

For the separate guard experiment, pass a trusted checkout containing the guard candidate.
The optional CPU run adds the same compiler shutdown to both copies.

```bash
git fetch origin 8fc8695e44e966100d1bddd7231995e997678524
git worktree add --detach ../ovis-guard-bench 8fc8695e44e966100d1bddd7231995e997678524
bun scripts/bench/toolchain.ts b428ed1c7039e54bda77f5adbb650c6678cffc8f node_modules/hc.tar.gz ../ovis-guard-bench
bun scripts/bench/toolchain.ts b428ed1c7039e54bda77f5adbb650c6678cffc8f node_modules/hc.tar.gz ../ovis-guard-bench --cpu
git worktree remove ../ovis-guard-bench
```

To replay the mutation matrix, run this Bash block in the changed checkout with Python 3.
The clone keeps the source layout the transpiler needs. The check aborts if the mutation sites
have moved or any copy fails to compile.

```bash
(
set -e
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
git clone --shared -q . "$dir"
cp formal/output-deadlines.tla.ts "$dir/formal/"
cp scripts/verify-tla.ts "$dir/scripts/"
ln -s "$PWD/node_modules" "$dir/node_modules"
cd "$dir"
python3 - "$dir" <<'PY'
from pathlib import Path
import sys
dest = Path(sys.argv[1])
source = Path("apps/host/terminal/output-window.ts").read_text()
cases = {
    "control": ("return this.sent;", "return this.sent;"),
    "late-stall": (">= deadline", "> deadline"),
    "late-pause": (">= pauseMax", "> pauseMax"),
    "early-stall": (">= deadline", ">= deadline - 1"),
    "early-pause": (">= pauseMax", ">= pauseMax - 1"),
    "alone": ("!alone && now", "now"),
    "progress": ("this.acknowledged = offset;", "this.acknowledged = offset; this.pausingSince = undefined;"),
    "duplicate": ("offset > this.acknowledged", "offset >= this.acknowledged"),
    "hard-limit": ('if (buffered >= OUTPUT_HARD_BYTES) return "stop"', 'if (buffered > OUTPUT_HARD_BYTES) return "stop"'),
}
for name, (needle, replacement) in cases.items():
    assert source.count(needle) == (2 if needle == ">= pauseMax" else 1), needle
    (dest/f"apps/host/terminal/bench-{name}.ts").write_text(source.replace(needle, replacement))
    for model in ("output-window", "output-deadlines"):
        spec = Path(f"formal/{model}.tla.ts").read_text()
        (dest/f"formal/{name}-{model}.tla.ts").write_text(spec.replace("/output-window.ts", f"/bench-{name}.ts"))
PY
bun -e 'import { runTsWorker } from "./scripts/verify-tla.ts";import {basename} from "node:path";
const results=await runTsWorker([...new Bun.Glob("formal/*-output-*.tla.ts").scanSync()].sort(),1);
for(const r of results) console.log(JSON.stringify({...r,file:basename(r.file),violation:r.violation?.name}));
if(results.length!==18||results.some(r=>!["success","invariant-violation"].includes(r.status))) process.exit(1);'
)
```
