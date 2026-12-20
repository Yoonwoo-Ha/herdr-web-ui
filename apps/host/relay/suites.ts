/**
 * The Noise suites this PC accepts: Suite 2 (hybrid X25519 + ML-KEM-768) is on by default, with Suite 1 (classical NK)
 * as fallback. `OVIS_RELAY_SUITE2=0` in the PC's environment restricts it to suite 1 alone.
 */

/** Every suite this PC accepts, strongest first: NKhfs (2), then NK (1). */
export const PC_SUITES: readonly number[] = [2, 1];
const CLASSICAL_SUITES: readonly number[] = [1];

/** One reading of the suites this PC accepts now: PC_SUITES, or suite 1 alone while the kill switch is on. */
export function pcSuites(env: Readonly<Record<string, string | undefined>> = process.env): readonly number[] {
  return env["OVIS_RELAY_SUITE2"] === "0" ? CLASSICAL_SUITES : PC_SUITES;
}
