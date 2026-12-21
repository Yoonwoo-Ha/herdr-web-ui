// Optional local diagnostics. A real host owns one runtime. No browser, pane or session identifiers,
// timestamps, prompt text or error strings enter a bucket. No writes on the delivery path.
import type { TelemetryRuntime } from "../../../packages/protocol/telemetry.ts";

type Outcome = "launch_started" | "launch_failed" | "submit_accepted" | "submit_refused" | "model_in_terminal"
  | "move_committed" | "move_rolled_back" | "move_interrupted";
type Counts = Partial<Record<Outcome, number>>;
let active: Counts | undefined;

export function countRuntime(outcome: Outcome): void {
  if (active) active[outcome] = Math.min(9999, (active[outcome] ?? 0) + 1);
}

/** The telemetry switch and the separate local opt-in must both allow this interval. */
export function localQuality(runtime: TelemetryRuntime, permission: () => number | null, write = (line: string) => console.info(line)) {
  let counts: Counts = {};
  let generation: number | null = null;
  const reset = () => {
    if (active === counts) active = undefined;
    counts = {};
    generation = null;
  };
  const update = (operation: "refresh" | "flush" | "stop") => {
    try {
      const current = permission();
      if (operation === "refresh" && generation === current) return;
      // A second host may have switched off and back on since this bucket began.
      // Only a continuous grant permits logging its totals.
      const previous = current !== null && current === generation ? counts : null;
      reset();
      if (operation !== "stop" && current !== null) {
        generation = current;
        active = counts;
      }
      if (previous && Object.keys(previous).length) write(JSON.stringify({ event: "runtime.quality", runtime, counts: previous }));
    } catch { reset(); }
  };
  update("refresh");
  const timer = setInterval(() => update("flush"), 60_000);
  timer.unref?.();
  return {
    reset,
    refresh() { update("refresh"); },
    stop() { clearInterval(timer); update("stop"); },
  };
}
