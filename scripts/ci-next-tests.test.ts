import { expect, it } from "bun:test";
import { ALSO, nextReader, nextTests, NOT } from "./ci-next-tests.ts";
import { importClosure } from "./ci-browser-parallel.ts";
import { suiteTestFiles, testFiles } from "./ci-test-timings.ts";
import { repo } from "./source-scan.ts";

const units = suiteTestFiles(testFiles(), "unit", { timings: {} });
const chosen = nextTests(units);

it("runs next/'s own tests for a change to it, and the old ones that load, walk or start it", () => {
  const own = units.filter((file) => file.startsWith("next/"));
  expect(own.length).toBeGreaterThan(0);
  expect(chosen).toEqual(expect.arrayContaining(own));
  for (const [how, file] of [
    ["the host starts with it", "apps/host/routes/next-routes.test.ts"], ["loads the host", "apps/web/src/lib/relay/transport.test.ts"], ["starts the host by its path", "apps/host/start-failure.test.ts"],
    ["what it may import", "scripts/next-boundary.test.ts"], ["walks every folder", "scripts/conventions.test.ts"], ["type-checks the checkout", "scripts/typecheck.test.ts"], ["copies the checkout", "apps/cli/plugin-launch.test.ts"],
    // next/bridge/ is held to the rules of the browser's code (the web role of ratchets/roots.json), and a build of today's page reads it
    ["what Safari can read", "apps/web/src/conventions.test.ts"], ["what the browser may do", "apps/host/conventions.test.ts"], ["the agents' names", "apps/host/catalog.conventions.test.ts"], ["what the page is built from", "scripts/size-budgets.test.ts"],
  ] as const) expect(chosen, how).toContain(file);
  expect(chosen).not.toContain("apps/host/core/keyed-paste.test.ts");
  expect(chosen.length).toBeLessThan(units.length / 4);
});

it("names in its two lists only what the rule gets wrong", () => {
  const reads = nextReader();
  expect(units, "gone, or no unit test any more").toEqual(expect.arrayContaining([...ALSO, ...NOT]));
  expect(ALSO.filter(reads), "the rule finds these by itself: take them off ALSO").toEqual([]);
  expect(NOT.filter((file) => !reads(file)), "the rule leaves these out by itself: take them off NOT").toEqual([]);
  expect(NOT.filter((file) => [...importClosure(repo, file).files].some((path) => path.startsWith("next/"))), "these load next/ now: take them off NOT").toEqual([]);
});
