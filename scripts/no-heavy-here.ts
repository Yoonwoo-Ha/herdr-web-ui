/**
 * Some PCs must not run Ovis checks and tests: the maintainer's PC runs editors, lanes and CI runners, and its tests go
 * to VMs instead. Such a PC has a marker file, `~/.config/ovis-dev/no-heavy-here` under the account's home as the
 * system knows it (not $HOME or $XDG_CONFIG_HOME, which test runners change for their children). With the marker,
 * `bun run check` and `bun test` (through its preload) stop at once with a one-line message, unless they run in
 * GitHub Actions (GITHUB_ACTIONS=true), where the PC's CI runner containers keep working. A VM has no marker.
 * OVIS_NO_HEAVY_MARKER names one more marker path (tests plant one there); it can add a refusal, never lift one.
 * Entry points that refuse: check.ts, the bun test preload, scripts/ci-tests.ts, the browser lanes (ci-browser.sh and
 * `bun run test:ui` and `bun run test:send` before they build, ci-browser-parallel.ts, browser-checks.ts --run and the command it suggests) and
 * every script that imports test-herdr.ts or own-herdr.ts.
 */
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

// The account's home as the system knows it; null when the system knows none (a container user without one).
function accountHome(): string | null {
  try {
    return userInfo().homedir || null;
  } catch {
    return null;
  }
}

export function markerPaths(env: Record<string, string | undefined> = process.env, home: string | null = accountHome()): string[] {
  const extra = env["OVIS_NO_HEAVY_MARKER"];
  return [...(home ? [join(home, ".config", "ovis-dev", "no-heavy-here")] : []), ...(extra ? [extra] : [])];
}

/** The refusal message when this run must not happen here, else null. */
export function heavyRefusal(
  what: string,
  env: Record<string, string | undefined> = process.env,
  home?: string | null,
  exists: (path: string) => boolean = existsSync,
): string | null {
  if (env["GITHUB_ACTIONS"] === "true") return null;
  const marker = markerPaths(env, home === undefined ? accountHome() : home).find((path) => exists(path));
  if (!marker) return null;
  return `${what} does not run on this PC (${marker}): run it on a VM from your worktree with \`dori heavy <label> -- <command>\``;
}

export function refuseHeavyHere(what: string): void {
  const message = heavyRefusal(what);
  if (message === null) return;
  console.error(message);
  process.exit(2);
}

// \`bun scripts/no-heavy-here.ts "<what>"\`: exit 2 with the message on a marked PC, for shell entry points.
if (import.meta.main) refuseHeavyHere(process.argv[2] ?? "this ovis check");
