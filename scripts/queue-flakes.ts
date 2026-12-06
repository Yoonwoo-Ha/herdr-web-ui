/**
 * A merge queue run (`merge_group`) tests a pull request that passed its own checks again, on top of main and the ones
 * ahead of it. A test that fails there once and passes when run again would take that pull request out of the queue and
 * rebuild every entry behind it, so in that event alone such a test does not fail its job: a unit or integration test
 * file that passes when run again alone (scripts/ci-tests.ts), or a browser script that passes on its second run
 * (scripts/ci-browser-parallel.ts). It is not quarantined: it still runs every time, and it is written down so that it
 * gets fixed: a JSON file in the job's artifact (`<CHECK_DIR>/queue-flakes/<suite>.json`), a warning, the job summary,
 * and, read back from the warning by .github/workflows/queue-flakes.yml, a comment on one tracking issue. A pull
 * request's run and a push run stay strict: there a test that needed a second run fails its job as before.
 */
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const FLAKE_TITLE = "Flaky test in the merge queue";
/** A line of a warning that holds a record as JSON, which scripts/queue-flakes-issue.ts reads back. */
export const RECORD_PREFIX = "ovis-flake: ";
/**
 * GitHub keeps 10 warnings of a step and 4,096 characters of each, so the records go out first (a browser lane's own
 * warnings follow them) and packed: each warning holds as many record lines as fit in MAX_MESSAGE characters, each line
 * at most MAX_LINE (a record of many tests takes several), each test name at most MAX_NAME, a cut one ending in a hash
 * of the whole name so that two long names stay two tests. At most MAX_WARNINGS warnings: when the records need more,
 * the last says how many tests did not fit, on a MORE_PREFIX line, and scripts/queue-flakes-issue.ts then reads them from
 * the job's log, where every record line is printed too. The JSON file keeps every record whole.
 */
export const MORE_PREFIX = "ovis-flake-more: ";
export const MAX_WARNINGS = 8;
export const MAX_MESSAGE = 3500;
export const MAX_LINE = 1000;
export const MAX_NAME = 300;

type Env = Record<string, string | undefined>;

export const passesOnRetry = (env: Env = process.env): boolean => env["GITHUB_EVENT_NAME"] === "merge_group";

export interface FlakeRecord {
  readonly suite: "unit" | "integration" | "browser";
  readonly file: string;
  /** the tests that failed on the first run; empty when the run named none (a crash or a browser script) */
  readonly tests: readonly string[];
  readonly run: string | null;
  readonly runner: string | null;
  readonly job: string | null;
}

export type Suite = FlakeRecord["suite"];

export function flakeRecord(suite: Suite, file: string, tests: readonly string[], env: Env = process.env): FlakeRecord {
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt } = env;
  return {
    suite,
    file,
    tests,
    run: server && repo && run ? `${server}/${repo}/actions/runs/${run}${attempt ? `/attempts/${attempt}` : ""}` : null,
    runner: env["RUNNER_NAME"] || null,
    job: env["GITHUB_JOB"] || null,
  };
}

/** The tests bun reported as failed, by its `(fail) describe > test [12.00ms]` lines, each once and in order. */
export function failedTests(output: string): string[] {
  const plain = output.replace(/\x1b\[[0-9;]*m/g, "");
  return [...new Set([...plain.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/gm)].map((match) => match[1]!.trim()))];
}

export const workflowData = (message: string): string =>
  message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

/** A name cut to about MAX_NAME characters, by code point so that no character is split, ending in the first 8 hex digits of the whole name's SHA-256. */
export const cutName = (name: string): string =>
  `${Array.from(name).slice(0, MAX_NAME - 13).join("")}... #${createHash("sha256").update(name).digest("hex").slice(0, 8)}`;

/** A record as warning lines: its tests, names cut to MAX_NAME, split over as many lines as MAX_LINE needs. */
export function recordLines(record: FlakeRecord): string[] {
  const line = (tests: readonly string[]): string => `${RECORD_PREFIX}${JSON.stringify({ ...record, tests })}`;
  const names = record.tests.map((name) => (name.length > MAX_NAME ? cutName(name) : name));
  if (names.length === 0) return [line([])];
  const lines: string[] = [];
  let chunk: string[] = [];
  for (const name of names) {
    if (chunk.length > 0 && line([...chunk, name]).length > MAX_LINE) {
      lines.push(line(chunk));
      chunk = [];
    }
    chunk.push(name);
  }
  return [...lines, line(chunk)];
}

const WARNING_HEAD = "Failed, then passed when run again. In a merge queue run that does not fail the job; recorded so that it gets fixed:";

/** The warnings' messages: the records' lines packed under MAX_MESSAGE characters each, at most MAX_WARNINGS of them. */
export function flakeWarnings(records: readonly FlakeRecord[], path = "the job's queue-flakes JSON file"): string[] {
  const lines = records.flatMap((record) => recordLines(record).map((line) => ({ line, tests: Math.max(1, (JSON.parse(line.slice(RECORD_PREFIX.length)) as FlakeRecord).tests.length) })));
  const pack = (room: number): { messages: string[]; left: number } => {
    const messages: string[] = [];
    let message = WARNING_HEAD;
    let index = 0;
    for (; index < lines.length; index++) {
      const { line } = lines[index]!;
      if (message !== WARNING_HEAD && message.length + 1 + line.length > MAX_MESSAGE) {
        if (messages.length + 1 === room) break;
        messages.push(message);
        message = WARNING_HEAD;
      }
      message += `\n${line}`;
    }
    return { messages: message === WARNING_HEAD ? messages : [...messages, message], left: lines.slice(index).reduce((sum, { tests }) => sum + tests, 0) };
  };
  const all = pack(MAX_WARNINGS);
  if (all.left === 0) return all.messages;
  // one warning fewer for the records, and the last one says what did not fit
  const some = pack(MAX_WARNINGS - 1);
  return [...some.messages, `${some.left} more flaky tests did not fit in GitHub's warnings of this step: the tracking issue reads them from this job's log, and ${path} keeps every record.\n${MORE_PREFIX}${some.left}`];
}

/**
 * Writes the records down: `<CHECK_DIR or .ci>/queue-flakes/<suite>.json`, the warnings of flakeWarnings and the job
 * summary. Returns the file's path, or null when there is nothing to record.
 */
export function reportFlakes(suite: Suite, records: readonly FlakeRecord[], env: Env = process.env, log: (line: string) => void = console.log): string | null {
  if (records.length === 0) return null;
  const dir = join(env["CHECK_DIR"] || ".ci", "queue-flakes");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${suite}.json`);
  writeFileSync(path, `${JSON.stringify({ records }, null, 2)}\n`);
  if (env["GITHUB_ACTIONS"]) {
    for (const message of flakeWarnings(records, path)) log(`::warning title=${FLAKE_TITLE}::${workflowData(message)}`);
    // every record line in the log as well, for the records past what the warnings hold
    for (const line of records.flatMap(recordLines)) log(line);
  }
  if (env["GITHUB_STEP_SUMMARY"]) {
    appendFileSync(env["GITHUB_STEP_SUMMARY"], `### ${FLAKE_TITLE}\n\nFailed, then passed when run again; in a merge queue run that does not fail the job. Recorded in \`${path}\` and on the tracking issue:\n\n${records.map((record) => `- \`${record.file}\`${record.tests.length > 0 ? `: ${record.tests.map((name) => `\`${name.replaceAll("`", "'")}\``).join(", ")}` : ""}`).join("\n")}\n`);
  }
  log(`Recorded ${records.length} flaky ${suite} ${records.length === 1 ? "file" : "files"} in ${path}`);
  return path;
}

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
 * The files that failed (or printed no result), each run once more, alone and one after another, in a merge queue run
 * only; anywhere else none is run again. A file that passes then is a flake: recorded, and no longer failed.
 */
export async function retryAlone(
  suite: Suite,
  failures: readonly { readonly file: string; readonly output: string }[],
  rerun: (file: string) => Promise<FileRun>,
  env: Env = process.env,
  log: (line: string) => void = console.log,
): Promise<{ failed: string[]; flakes: FlakeRecord[] }> {
  if (!passesOnRetry(env) || failures.length === 0) return { failed: failures.map(({ file }) => file), flakes: [] };
  log(`\n${suite}: a merge queue run, so each of the ${failures.length} failed ${failures.length === 1 ? "file runs" : "files run"} once more, alone`);
  const failed: string[] = [];
  const flakes: FlakeRecord[] = [];
  for (const { file, output } of failures) {
    const again = await rerun(file);
    if (passed(again)) {
      const record = flakeRecord(suite, file, failedTests(output), env);
      flakes.push(record);
      log(`FLAKY ${file}: failed, then passed when run again alone${record.tests.length > 0 ? ` (failed first: ${record.tests.join("; ")})` : ""}; in a merge queue run that does not fail the job`);
    } else {
      failed.push(file);
      log(`FAILED AGAIN ${file}: it failed when run again alone too`);
    }
  }
  reportFlakes(suite, flakes, env, log);
  return { failed, flakes };
}
