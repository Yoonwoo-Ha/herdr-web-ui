import { realpathSync } from "node:fs";
import type { BunRefusal, BunUpdate } from "../../../packages/protocol/bun-requirement.ts";
import { bunFloor } from "../../../packages/protocol/bun-requirement.ts";
import { tripleAtLeast } from "./semver.ts";

/** Homebrew's default prefixes; a Bun it keeps elsewhere is still under a Cellar */
const BREW = ["/opt/homebrew/", "/home/linuxbrew/.linuxbrew/"];

/** What replaces the Bun at `bun`, by where it is and where its links lead. */
export function bunUpdate(bun: string = process.execPath): BunUpdate {
  let real = bun;
  try { real = realpathSync(bun); } catch { /* judged by its name alone */ }
  return [bun, real].some((path) => path.includes("/Cellar/") || BREW.some((prefix) => path.startsWith(prefix))) ? "brew upgrade bun" : "bun upgrade";
}

/**
 * Why the Bun `have` (its `--version`) at `bun` cannot run the Ovis whose package.json is `manifest`, or null. A version
 * that does not read as one is let through: the install then says what is wrong with it.
 */
export function bunRefusal(manifest: string, ovis: string, have: string, bun: string = process.execPath): BunRefusal | null {
  const floor = bunFloor(manifest);
  const version = /^\d+\.\d+\.\d+/.exec(have.trim())?.[0];
  if (floor === null || version === undefined || tripleAtLeast(version, floor)) return null;
  return { ovis, floor: floor.replace(/\.0$/, ""), have: version, update: bunUpdate(bun) };
}
