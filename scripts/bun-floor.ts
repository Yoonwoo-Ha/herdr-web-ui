/**
 * What the Bun running this comes to for the checkout around it. `bun scripts/bun-floor.ts` is the installers' own check
 * (scripts/preflight.sh and preflight.ps1): it prints one sentence and exits 1 where Ovis cannot run on this Bun.
 * scripts/typecheck.ts asks typecheckAnswer. Nothing here needs node_modules: it runs before `bun install`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bunRefusal, bunUpdate } from "../apps/host/platform/bun-update.ts";
import { tripleAtLeast } from "../apps/host/platform/semver.ts";
import { isReleaseFolder } from "../apps/host/platform/update-state.ts";
import { bunNeed, bunRefusalText } from "../packages/protocol/bun-requirement.ts";

const ROOT = join(import.meta.dir, "..");

export interface TypecheckRun {
  root: string;
  manifest: string;
  /** Bun.version */
  have: string;
  bun?: string;
  /** `bun run check` and CI ask for it (OVIS_PC_ROW_RULE=1): it is never left out then */
  asked: boolean;
}

/** `bun run` adds no `error: script "typecheck" exited with code 1` line of its own after this one: the sentence stays the last. */
export const REFUSED = 2;

/**
 * Null where the type check runs; else what it says instead, and its exit code. It is Bun's own `bun check`, which came
 * with the Bun in packageManager: 1.4.2 runs package.json's `check` script by that name, and 1.4.4 and 1.4.5 report errors
 * that are none. An update runs it by way of the updater of the version before, on whatever Bun the PC has, and has
 * no use for it (CI checked the release), so there it is left out; anywhere else it asks for that Bun.
 */
export function typecheckAnswer({ root, manifest, have, bun, asked }: TypecheckRun): { line: string; code: 0 | typeof REFUSED } | null {
  const { version, packageManager } = JSON.parse(manifest) as { version: string; packageManager: string };
  const minor = /^bun@(\d+\.\d+)\./.exec(packageManager)?.[1];
  if (minor === undefined) throw new Error(`package.json's packageManager names no Bun: ${packageManager}`);
  if (tripleAtLeast(/^\d+\.\d+\.\d+/.exec(have)?.[0] ?? "", `${minor}.0`)) return null;
  if (!asked && isReleaseFolder(root)) {
    const refusal = bunRefusal(manifest, version, have, bun);
    return refusal === null
      ? { line: `Type check left out: it needs Bun ${minor}, this PC has ${have}, and CI checked this release.`, code: 0 }
      : { line: bunRefusalText(refusal), code: REFUSED };
  }
  return { line: `The type check needs Bun ${minor} or newer; this is Bun ${have}. Update it with: ${bunUpdate(bun)}`, code: REFUSED };
}

if (import.meta.main) {
  const manifest = readFileSync(join(ROOT, "package.json"), "utf8");
  const refusal = bunRefusal(manifest, (JSON.parse(manifest) as { version: string }).version, Bun.version);
  if (refusal !== null) {
    console.log(`${bunNeed(refusal)} Update it with: ${refusal.update}`);
    process.exit(1);
  }
}
