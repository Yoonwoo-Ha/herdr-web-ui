/**
 * The render bench's rules: the base and the candidate are measured in the same job, interleaved, and a row is
 * compared only where the base side got all its work done. A trip, or a page that failed only on the candidate, counts
 * only when the confirm pass shows it again. The committed baseline guards the runner (is it the machine the baseline
 * came from, and does the base measure as it did) and, where it does, catches creep on main.
 */
export const ROUNDS = 5;
/** a row is a slowdown when the candidate's busy share is this many times the base's, and past the row's floor */
export const REGRESSION_FACTOR = 1.1;
/** a side must deliver this share of its scheduled writes and frames; the base below it says nothing */
export const MIN_WRITES_PCT = 95;
export const MIN_FRAMES_PCT = 97;
/** on the baseline's own runner class the base side must measure within this share of the recorded numbers */
export const GUARD_TOLERANCE = 0.15;
/** main fails when a gated row is this much over the recorded baseline while its base stays this close to it */
export const CREEP_TOLERANCE = 0.1;
export const CREEP_CONTROL = 0.05;
/** a candidate that draws the last marker this much later than the base, and this many ms later, is slower */
export const DRAIN_FACTOR = 1.5;
export const DRAIN_FLOOR_MS = 200;
/** the measuring window's version: a baseline recorded with another one does not apply */
export const PROTOCOL = 2;

export interface Row {
  /** "<panes>" or "<panes>/<stride>", as the harness names a scene */
  readonly scene: string;
  /** points the busy share must also grow by; null: measured and reported, never gated */
  readonly floor: number | null;
}

export const ROWS: readonly Row[] = [
  { scene: "1", floor: 1.5 },
  { scene: "15", floor: 4 },
  { scene: "50/6", floor: 4 },
  { scene: "50", floor: null },
];

export interface Sample {
  readonly rendererKind: string;
  readonly busyPct: number;
  readonly writesPct: number;
  readonly framesPct: number;
  /** from the last tick until every pane drew the end marker */
  readonly drainMs: number;
}

export interface Side {
  readonly samples: readonly Sample[];
  /** page runs that threw or timed out, a pane that never drew the end marker among them */
  readonly failures: number;
}

export interface RowRuns {
  readonly scene: string;
  readonly base: Side;
  readonly candidate: Side;
}

export type RowKind = "pass" | "regression" | "inconclusive" | "failure" | "reported";

export interface RowVerdict {
  readonly scene: string;
  readonly kind: RowKind;
  readonly base: number | null;
  readonly candidate: number | null;
  readonly reason: string;
}

export function median(values: readonly number[]): number | null {
  const finite = values.filter(Number.isFinite).sort((a, b) => a - b);
  return finite.length === 0 ? null : finite[Math.floor(finite.length / 2)]!;
}

const busy = (side: Side) => median(side.samples.map((sample) => sample.busyPct));
const delivered = (side: Side) => ({
  writes: median(side.samples.map((sample) => sample.writesPct)) ?? 0,
  frames: median(side.samples.map((sample) => sample.framesPct)) ?? 0,
});
const keptUp = ({ writes, frames }: { writes: number; frames: number }) => writes >= MIN_WRITES_PCT && frames >= MIN_FRAMES_PCT;
const share = ({ writes, frames }: { writes: number; frames: number }) => `${writes.toFixed(1)}% of its writes and ${frames.toFixed(1)}% of its frames`;

export function judgeRow(row: Row, runs: RowRuns): RowVerdict {
  const base = busy(runs.base);
  const candidate = busy(runs.candidate);
  const verdict = (kind: RowKind, reason: string): RowVerdict => ({ scene: row.scene, kind, base, candidate, reason });
  const failed = runs.candidate.failures + runs.base.failures;
  if (row.floor === null) return verdict("reported", failed > 0 ? `stress row, never gated (${failed} page run(s) failed)` : "stress row, never gated");
  if (runs.candidate.failures > 0 && runs.base.failures === 0) return verdict("failure", `the candidate's page failed ${runs.candidate.failures} time(s) and the base's did not`);
  if (runs.base.failures > 0 || runs.base.samples.length < ROUNDS || runs.candidate.samples.length < ROUNDS) {
    return verdict("inconclusive", "missing samples");
  }
  const baseDelivered = delivered(runs.base);
  if (!keptUp(baseDelivered)) return verdict("inconclusive", `saturated on this runner: the base delivered ${share(baseDelivered)}`);
  const candidateDelivered = delivered(runs.candidate);
  // less work done can look cheaper: a candidate that falls behind where the base kept up is slower, whatever its share
  if (!keptUp(candidateDelivered)) return verdict("regression", `the base kept up and the candidate delivered ${share(candidateDelivered)}`);
  const baseDrain = median(runs.base.samples.map((sample) => sample.drainMs)) ?? 0;
  const candidateDrain = median(runs.candidate.samples.map((sample) => sample.drainMs)) ?? 0;
  // a late last draw lengthens the window and so lowers the busy share: it is judged on its own
  if (candidateDrain >= baseDrain * DRAIN_FACTOR && candidateDrain - baseDrain >= DRAIN_FLOOR_MS) {
    return verdict("regression", `the candidate drew its last output ${Math.round(candidateDrain)} ms after its last write, the base ${Math.round(baseDrain)} ms`);
  }
  const slower = candidate! >= base! * REGRESSION_FACTOR && candidate! - base! >= row.floor;
  return verdict(slower ? "regression" : "pass", `${base!.toFixed(1)}% -> ${candidate!.toFixed(1)}% busy`);
}

/** whether a first pass needs a confirm pass: a trip or a candidate-only failure */
export const needsConfirm = (first: RowVerdict): boolean => first.kind === "regression" || first.kind === "failure";

/** a trip or a candidate-only failure counts only when the confirm pass shows it again; a confirm that says nothing stays inconclusive */
export function confirmed(first: RowVerdict, again: RowVerdict | undefined): RowVerdict {
  if (!needsConfirm(first)) return first;
  if (again === undefined) return { ...first, kind: "inconclusive", reason: `${first.kind} once and not measured again` };
  if (again.kind === first.kind) return { ...again, reason: `${again.reason}, on both passes` };
  if (again.kind === "regression" || again.kind === "failure" || again.kind === "inconclusive") {
    return { ...again, kind: "inconclusive", reason: `${first.kind} on the first pass, ${again.kind} on the confirm pass (${again.reason})` };
  }
  return { ...again, reason: `${first.kind} on the first pass only (${again.reason})` };
}

export const EXIT = { pass: 0, failure: 1, regression: 3, inconclusive: 4 } as const;

/**
 * The job's exit: a confirmed candidate-only failure or a confirmed regression fails it; an inconclusive gated row fails
 * only on main (on a PR it is reported and passes, so runner noise does not teach people to rerun a red check).
 */
export function exitCode(rows: readonly RowVerdict[], onMain: boolean): number {
  if (rows.some((row) => row.kind === "failure")) return EXIT.failure;
  if (rows.some((row) => row.kind === "regression")) return EXIT.regression;
  if (onMain && rows.some((row) => row.kind === "inconclusive")) return EXIT.inconclusive;
  return EXIT.pass;
}

export interface Fingerprint {
  readonly cpu: string;
  readonly cpus: number;
  readonly chromeMajor: number;
}

export interface Baseline {
  readonly protocol?: number;
  readonly fingerprint: Fingerprint;
  /** recorded median busy share per scene */
  readonly busyPct: Readonly<Record<string, number>>;
}

const sameRunnerClass = (a: Fingerprint, b: Fingerprint): boolean => a.cpu === b.cpu && a.cpus === b.cpus && a.chromeMajor === b.chromeMajor;
/** a record applies to a run on its runner class measured with the same window */
export const baselineApplies = (baseline: Baseline, here: Fingerprint): boolean => baseline.protocol === PROTOCOL && sameRunnerClass(baseline.fingerprint, here);

type Medians = Readonly<Record<string, number | null | undefined>>;
const gated = () => ROWS.filter((row) => row.floor !== null).map((row) => row.scene);
const near = (measured: number, recorded: number) => Math.abs(measured - recorded) <= recorded * GUARD_TOLERANCE;

/** guard 1: on the baseline's runner class, a base side that measures far from the record makes main inconclusive */
export function runnerDrift(baseline: Baseline, here: Fingerprint, baseMedians: Medians): string[] {
  if (!baselineApplies(baseline, here)) return [];
  return gated().flatMap((scene) => {
    const recorded = baseline.busyPct[scene];
    const measured = baseMedians[scene];
    if (recorded === undefined || measured === null || measured === undefined || near(measured, recorded)) return [];
    return [`${scene}: base measured ${measured.toFixed(1)}% busy, recorded ${recorded.toFixed(1)}%`];
  });
}

/**
 * guard 2, on a push to main: a gated row this much over the record is creep that each PR alone passed, judged only
 * where the base, run beside it, still measures as recorded (otherwise the runner moved, which guard 1 reports)
 */
export function creep(baseline: Baseline, here: Fingerprint, baseMedians: Medians, candidateMedians: Medians): string[] {
  if (!baselineApplies(baseline, here)) return [];
  return gated().flatMap((scene) => {
    const recorded = baseline.busyPct[scene];
    const control = baseMedians[scene];
    const measured = candidateMedians[scene];
    if (recorded === undefined || control === null || control === undefined || measured === null || measured === undefined) return [];
    if (Math.abs(control - recorded) > recorded * CREEP_CONTROL || measured <= recorded * (1 + CREEP_TOLERANCE)) return [];
    return [`${scene}: main measures ${measured.toFixed(1)}% busy, recorded ${recorded.toFixed(1)}%`];
  });
}

/** what the report says about the baseline guards on this runner */
export function baselineNote(baseline: Baseline, here: Fingerprint): string {
  const { cpu, cpus, chromeMajor } = baseline.fingerprint;
  if (baseline.protocol !== PROTOCOL) return "baseline.json was recorded with another measuring window: drift and creep are not checked.";
  return baselineApplies(baseline, here)
    ? "baseline.json applies to this runner: drift and creep are checked."
    : `baseline.json was recorded on ${cpu}, ${cpus} CPUs, Chrome ${chromeMajor}: not this runner, so drift and creep are not checked.`;
}

export function table(rows: readonly RowVerdict[]): string {
  const pct = (value: number | null) => (value === null ? "-" : `${value.toFixed(1)}%`);
  return [
    "| Scene | Base busy | Candidate busy | Verdict | Why |",
    "| --- | ---: | ---: | --- | --- |",
    ...rows.map((row) => `| ${row.scene} | ${pct(row.base)} | ${pct(row.candidate)} | ${row.kind} | ${row.reason} |`),
  ].join("\n");
}
