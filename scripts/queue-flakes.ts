/**
 * A unit or integration test file that failed in CI is run once more, alone (scripts/ci-tests.ts), and a browser script
 * once more (scripts/ci-browser.sh); one that passes then is a flake.
 *
 * What a flake does to the job depends on the run. A merge queue run (`merge_group`) tests a pull request that passed
 * its own checks again, on top of main and the ones ahead of it; a flake there would take it out of the queue and
 * rebuild every entry behind it, so there alone a flake does not fail its job. A pull request's run and a push run stay
 * strict: the job fails as before, and past MAX_STRICT_RERUNS failed files none is run again (that many failures are a
 * break, not a flake). Outside GitHub Actions no file is run again.
 */
export const MAX_STRICT_RERUNS = 3;

type Env = Record<string, string | undefined>;

export const passesOnRetry = (env: Env = process.env): boolean => env["GITHUB_EVENT_NAME"] === "merge_group";

/** The tests bun reported as failed, by its `(fail) describe > test [12.00ms]` lines, each once and in order. */
export function failedTests(output: string): string[] {
  const plain = output.replace(/\x1b\[[0-9;]*m/g, "");
  return [...new Set([...plain.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/gm)].map((match) => match[1]!.trim()))];
}

export const workflowData = (message: string): string =>
  message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

export interface FileRun {
  readonly code: number;
  readonly output: string;
}

/** Whether a file's run passed: exit 0 with bun's count lines read (a run that printed none proves nothing). */
export const passed = (run: FileRun): boolean => {
  const plain = run.output.replace(/\x1b\[[0-9;]*m/g, "");
  return run.code === 0 && /^\s*\d+ pass$/m.test(plain) && /^\s*0 fail$/m.test(plain);
};

/**
 * The files that failed (or printed no result), each run once more, alone and one after another, in a GitHub Actions
 * run: the ones that fail the job. They stay failed but in a merge queue run (the module comment says which are run
 * again where).
 */
export async function retryAlone(
  suite: "unit" | "integration",
  failures: readonly { readonly file: string; readonly output: string }[],
  rerun: (file: string) => Promise<FileRun>,
  env: Env = process.env,
  log: (line: string) => void = console.log,
): Promise<string[]> {
  const all = failures.map(({ file }) => file);
  if (env["GITHUB_ACTIONS"] !== "true" || failures.length === 0) return all;
  const queue = passesOnRetry(env);
  if (!queue && failures.length > MAX_STRICT_RERUNS) {
    log(`\n${suite}: ${failures.length} files failed, more than the ${MAX_STRICT_RERUNS} a strict run runs again: none is`);
    return all;
  }
  log(`\n${suite}: each of the ${failures.length} failed ${failures.length === 1 ? "file runs" : "files run"} once more, alone; ${queue ? "a merge queue run, so one that passes then does not fail the job" : "the job still fails over one that passes then"}`);
  const failed: string[] = [];
  for (const { file, output } of failures) {
    // a rerun that cannot even start failed again: the rest are still run and reported
    let again: FileRun;
    try { again = await rerun(file); } catch (error) { again = { code: 1, output: `ci-tests: the run again could not start: ${error instanceof Error ? error.message : String(error)}` }; }
    const tests = failedTests(output);
    if (passed(again)) {
      if (!queue) failed.push(file);
      log(`FLAKY ${file}: failed, then passed when run again alone${tests.length > 0 ? ` (failed first: ${tests.join("; ")})` : ""}; ${queue ? "in a merge queue run that does not fail the job" : "the job still fails"}`);
    } else {
      failed.push(file);
      log(`FAILED AGAIN ${file}: it failed when run again alone too`);
    }
  }
  return failed;
}
