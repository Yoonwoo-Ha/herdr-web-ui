/**
 * The Bun a source install of Ovis needs on the PC that runs it, and the one sentence that says a PC's Bun is too old.
 *
 * The one source is `engines.bun` in the root package.json: the oldest Bun that installs, builds and serves Ovis
 * (scripts/source-upgrade-probe.ts updates to a checkout on it). `packageManager` is another thing, the exact Bun Ovis is
 * developed and checked with, and no PC that only runs Ovis is held to it.
 *
 * The text is English on the wire (UpdateStatus.error, a script's output). A client reads it back with readBunRefusal and
 * says it in its own language, so a supervisor of any version that shows a script's output shows it too.
 */

/** `bun upgrade` replaces the Bun that bun.sh installed; Homebrew's own is Homebrew's to replace. */
export type BunUpdate = "bun upgrade" | "brew upgrade bun";

export interface BunRefusal {
  /** the Ovis version that asks for it */
  readonly ovis: string;
  /** the oldest Bun it runs on, without a patch of 0: "1.5" */
  readonly floor: string;
  /** the Bun this PC has */
  readonly have: string;
  readonly update: BunUpdate;
}

/** `engines.bun` of a package.json's text, as the X.Y.Z of its `>=X.Y.Z`; null where it names none (0.5.18 and before). */
export function bunFloor(manifest: string): string | null {
  try {
    const { engines } = JSON.parse(manifest) as { engines?: { bun?: unknown } | null };
    return typeof engines?.bun === "string" ? /^>=(\d+\.\d+\.\d+)$/.exec(engines.bun)?.[1] ?? null : null;
  } catch { return null; }
}

/** Without what to do next, which differs between an update and an install. */
export const bunNeed = ({ ovis, floor, have }: BunRefusal): string => `Ovis ${ovis} needs Bun ${floor} or newer; this PC has ${have}.`;

/** Homebrew deletes the Bun it replaces, which is the file a running Ovis starts its programs with: that one restarts first. */
export const bunRefusalText = (refusal: BunRefusal): string =>
  `${bunNeed(refusal)} Run \`${refusal.update}\` on the PC${refusal.update === "brew upgrade bun" ? " and restart Ovis there" : ""}, then press Update and restart.`;

const REFUSAL = /Ovis ([\w.+-]+) needs Bun ([\w.+-]+) or newer; this PC has ([\w.+-]+)\. Run `(bun upgrade|brew upgrade bun)`/;

/** The refusal in an update's error, whatever stands around it (an older updater puts the command it ran in front). */
export function readBunRefusal(error: string): BunRefusal | null {
  const [, ovis, floor, have, update] = REFUSAL.exec(error) ?? [];
  return ovis && floor && have && update ? { ovis, floor, have, update: update as BunUpdate } : null;
}

/** The Bun this Ovis was started with is no longer where it was (`brew upgrade bun` deletes it). */
export const BUN_GONE = "Bun was replaced on this PC after Ovis started. Restart Ovis there, then press Update and restart.";
