/**
 * The unit tests Fast checks runs for a change to next/ alone (UNIT_SHARD=next, scripts/ci-tests.ts): next/'s own, and
 * the old ones that read or load it. An old test counts when it imports a file of next/ through any chain, or when it or
 * a helper it imports lists the checkout's files or starts the host by its path. So a new test is judged by what it
 * says, and nobody has to name it here. full-ci.yml runs every test on main once a day, for what this misses.
 *
 * The two lists are what the rule gets wrong. They were measured on 2026-12-24: every unit file ran under strace on
 * GitHub's machines, and each path it and its children opened was compared with next/ (94 of 1,374 old files did).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type FileImports, importClosure } from "./import-closure.ts";

/** A test, or what only tests load: a phrase in the product's own code says nothing of what the test does. */
const TEST_SIDE = /^scripts\/|[.-](?:test|test-helpers|fixture|fake)\.tsx?$/;
const LISTS_OR_STARTS = /\bls-files\b|\bGlob\(|\bapps\/host\/(?:index|managed)\.ts|import\.meta\.dir[^)\n]*"(?:index|managed)\.ts"/;

/** They open next/ and nothing in their text shows it: one copies the checkout, two start a bun in it. */
export const ALSO: readonly string[] = ["apps/cli/plugin-launch.test.ts", "scripts/no-heavy-here.test.ts", "scripts/test-git.test.ts"];

/**
 * They match, and passed without opening a file of next/ or git's list of the checkout's files (pty-sidecar and verify-tla
 * ask git only for a crate and for a commit). A match that did read that list stays, and so do the two that start the host
 * only beside a live herdr-core.
 */
export const NOT: readonly string[] = [
  "apps/host/route-paths.conventions.test.ts",
  "apps/host/services/access/devices.test.ts", "apps/host/services/files/files.test.ts", "apps/host/services/updates/rust-host-install.test.ts",
  "apps/host/socket-handlers.conventions.test.ts",
  "packages/mux/relay-e2ee.spike.test.ts", "scripts/bench/bench.test.ts", "scripts/build-cache.test.ts",
  "scripts/check-report.test.ts", "scripts/check.test.ts", "scripts/guards/lint-declarations.test.ts", "scripts/image-text-scan.test.ts",
  "scripts/native-matrix.test.ts", "scripts/ovis-site.test.ts", "scripts/pty-sidecar.test.ts",
  "scripts/ratchets/growth.test.ts", "scripts/ratchets/moves.test.ts", "scripts/ratchets/tighten.test.ts", "scripts/release-guards.test.ts",
  "scripts/release-upload.test.ts", "scripts/self-hosted-runner.test.ts", "scripts/source-scan.test.ts",
  "scripts/source-upgrade-probe.test.ts", "scripts/status-lifetime.test.ts", "scripts/unit-batch.test.ts", "scripts/verify-attach-join.test.ts",
  "scripts/verify-det.test.ts", "scripts/verify-pending-lease.test.ts", "scripts/verify-relay-mux.test.ts",
  "scripts/verify-status-collector.test.ts", "scripts/verify-tla-touched.test.ts", "scripts/verify-tla.test.ts", "scripts/verify-turn-gate.test.ts",
];

/** A file of next/ that the old Ovis does not load: apps/web/bridge/lib/ is built into its page too, and its server loads packages/api/lib/, so scripts/ci-next-only.sh does not take a change to either for one to next/ alone. */
export const isNextAlone = (file: string): boolean => ["apps/web/client/", "apps/web/bridge/", "apps/web/demo/", "apps/web/ways/", "packages/api/", "packages/agents/", "packages/wire/"].some((folder) => file.startsWith(folder)) && !["apps/web/bridge/lib/", "packages/api/lib/"].some((folder) => file.startsWith(folder));

/** Whether the rule alone takes a test. */
export function nextReader(root: string = join(import.meta.dir, "..")): (test: string) => boolean {
  const imports = new Map<string, FileImports>();
  const matches = new Map<string, boolean>();
  const listsOrStarts = (file: string): boolean => {
    let found = matches.get(file);
    if (found === undefined) matches.set(file, found = TEST_SIDE.test(file) && LISTS_OR_STARTS.test(readFileSync(join(root, file), "utf8")));
    return found;
  };
  return (test) => [...importClosure(root, test, imports).files].some((file) => isNextAlone(file) || listsOrStarts(file));
}

export function nextTests(tests: readonly string[], root?: string): string[] {
  const reads = nextReader(root);
  return tests.filter((test) => ALSO.includes(test) || (!NOT.includes(test) && reads(test)));
}
