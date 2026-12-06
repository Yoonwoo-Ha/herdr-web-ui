/**
 * Raises the flakes one merge queue run of CI recorded (scripts/queue-flakes.ts) into one tracking issue:
 *   bun scripts/queue-flakes-issue.ts --repo owner/name --run <id> [--attempt <n>] [--dry-run]
 * .github/workflows/queue-flakes.yml runs it once that run has ended, in a job of its own that holds the issues: write
 * token no test job gets. It reads the run's warnings titled FLAKE_TITLE, never its artifacts (a privileged job that took
 * one would make the run it is in hosted and cacheless as a whole: scripts/privileged-jobs-workflow.test.ts). The issue is
 * the open one titled ISSUE_TITLE that the workflow's token opened, created when there is none; each test that no comment
 * of that token names yet gets a comment of its own, which carries the test's hidden key, so a test is commented on
 * once. --dry-run prints what it would write and writes nothing.
 */
import { parseArgs } from "node:util";
import { ISSUE_AUTHOR, issueAction, type ListedIssue } from "./ci-flakes-issue.ts";
import { gh } from "./ci-flakes.ts";
import { FLAKE_TITLE, MORE_PREFIX, RECORD_PREFIX, type FlakeRecord } from "./queue-flakes.ts";

export const ISSUE_TITLE = "Flaky tests seen in the merge queue";
const SUITES: readonly string[] = ["unit", "integration", "browser"];
const MAX_CELL = 300;

export interface Annotation {
  readonly title: string | null;
  readonly message: string | null;
}

const text = (value: unknown): value is string => typeof value === "string";
const textOrNull = (value: unknown): value is string | null => value === null || text(value);

/** A warning's records, one per line that holds one; `unreadable` counts the record lines in any other shape. */
export function recordsOf(annotation: Annotation): { records: FlakeRecord[]; unreadable: number } {
  if (annotation.title !== FLAKE_TITLE || annotation.message === null) return { records: [], unreadable: 0 };
  const lines = annotation.message.split("\n").filter((candidate) => candidate.startsWith(RECORD_PREFIX));
  const records = lines.map(recordOf).filter((record): record is FlakeRecord => record !== null);
  return { records, unreadable: lines.length - records.length };
}

/** Whether a job's warnings say that more records than they hold are in its log. */
export const morePastWarnings = (annotations: readonly Annotation[]): boolean =>
  annotations.some((annotation) => annotation.title === FLAKE_TITLE && (annotation.message ?? "").split("\n").some((line) => line.startsWith(MORE_PREFIX)));

/**
 * The records a job's log holds: its lines that end in a record line after the runner's timestamp. A warning's own
 * command line holds its record lines escaped (`%0A`), so none of them is read twice from it.
 */
export function recordsInLog(log: string): { records: FlakeRecord[]; unreadable: number } {
  const lines = [...log.matchAll(new RegExp(`^\\S+ (${RECORD_PREFIX}.*?)\\r?$`, "gm"))].map((match) => match[1]!);
  const records = lines.map(recordOf).filter((record): record is FlakeRecord => record !== null);
  return { records, unreadable: lines.length - records.length };
}

/** A record line's record, when it has a record's shape; anything else is null. */
export function recordOf(line: string): FlakeRecord | null {
  let value: unknown;
  try { value = JSON.parse(line.slice(RECORD_PREFIX.length)); } catch { return null; }
  if (typeof value !== "object" || value === null) return null;
  const { suite, file, tests, run, runner, job } = value as Record<string, unknown>;
  if (!text(suite) || !SUITES.includes(suite) || !text(file) || file === "" || !Array.isArray(tests) || !tests.every(text)) return null;
  if (!textOrNull(run) || !textOrNull(runner) || !textOrNull(job)) return null;
  return { suite: suite as FlakeRecord["suite"], file, tests, run, runner, job };
}

export interface IssueComment {
  readonly body: string | null;
  readonly user: { readonly login: string } | null;
}

// a key counts only on a line of its own, as commentBody writes it: a test name, which is always one line inside a
// code span, cannot pass for one
const MARK = /^<!-- queue-flake: ([^\s>]+) -->$/gm;
const mark = (key: string): string => `<!-- queue-flake: ${encodeURIComponent(key)} -->`;

/** The keys the issue's comments carry: only comments this workflow's token wrote count, so a quoted key hides nothing. */
export function seenKeys(comments: readonly IssueComment[]): Set<string> {
  const seen = new Set<string>();
  for (const { body } of comments.filter((comment) => comment.user?.login === ISSUE_AUTHOR)) {
    for (const [, key] of (body ?? "").matchAll(MARK)) {
      try { seen.add(decodeURIComponent(key!)); } catch { /* not a key this script wrote */ }
    }
  }
  return seen;
}

/** Each test of the records that no comment names yet, once (a test two jobs recorded included), with its record. */
export function newFlakes(records: readonly FlakeRecord[], seen: ReadonlySet<string>): { record: FlakeRecord; key: string; test: string | null }[] {
  const taken = new Set(seen);
  return records.flatMap((record) => (record.tests.length > 0 ? record.tests : [null]).flatMap((test) => {
    const key = test === null ? record.file : `${record.file} > ${test}`;
    if (taken.has(key)) return [];
    taken.add(key);
    return [{ record, key, test }];
  }));
}

/** Text as a code span: one line, no backtick, at most MAX_CELL characters. */
function code(value: string): string {
  const line = value.replace(/\s+/g, " ").replaceAll("`", "'").trim();
  return `\`${line.length > MAX_CELL ? `${line.slice(0, MAX_CELL - 3)}...` : line}\``;
}

export function commentBody(record: FlakeRecord, key: string, test: string | null, repo: string): string {
  const runPage = `https://github.com/${repo}/actions/runs/`;
  const run = record.run === null ? "-" : record.run.startsWith(runPage) && /^[\w/:.-]+$/.test(record.run) ? record.run : code(record.run);
  return [
    `${code(record.file)} (${record.suite}) failed, then passed when run again, in a merge queue run. That did not fail the job; fix the race so it stops.`,
    "",
    `- Test: ${test === null ? "the script as a whole" : code(test)}`,
    `- Run: ${run}`,
    `- Runner: ${record.runner === null ? "-" : code(record.runner)}, job ${record.job === null ? "-" : code(record.job)}`,
    "",
    mark(key),
  ].join("\n");
}

/** The issue every reporter comments on: the oldest open one of ISSUE_TITLE by its author, else the one just created. */
export function oldestIssue(open: readonly ListedIssue[], created: number): number {
  const action = issueAction(open, ISSUE_TITLE);
  return action.kind === "update" && action.number < created ? action.number : created;
}

export const ISSUE_BODY = [
  "<!-- Written by .github/workflows/queue-flakes.yml (scripts/queue-flakes-issue.ts). -->",
  "In a merge queue run (`merge_group`), a test file that fails and then passes when run again alone, or a browser script that passes on its second run, does not fail its job, so a flake no longer takes a pull request out of the queue (scripts/queue-flakes.ts). It is not quarantined: it still runs every time. Each such test gets one comment below, the first time it is seen, with the run it was seen in.",
  "",
  "Fix the race in the test or the app, in a pull request of its own that waits on the exact state the test needs, never a fixed sleep. A pull request's own run stays strict: there the same flake fails its job.",
].join("\n");

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { repo: { type: "string" }, run: { type: "string" }, attempt: { type: "string", default: "1" }, "dry-run": { type: "boolean", default: false } },
  });
  const { repo, run, attempt } = values;
  if (!repo || !run || !/^\d+$/.test(run) || !/^\d+$/.test(attempt)) throw new Error("Usage: bun scripts/queue-flakes-issue.ts --repo owner/name --run <id> [--attempt <n>] [--dry-run]");
  const jobPages: { jobs: { id: number; name: string }[] }[] = JSON.parse(await gh(["api", `repos/${repo}/actions/runs/${run}/attempts/${attempt}/jobs?per_page=100`, "--paginate", "--slurp"]));
  const records: FlakeRecord[] = [];
  let unreadable = 0;
  for (const job of jobPages.flatMap((page) => page.jobs)) {
    const annotations = (JSON.parse(await gh(["api", `repos/${repo}/check-runs/${job.id}/annotations?per_page=100`, "--paginate", "--slurp"])) as Annotation[][]).flat();
    // past what GitHub keeps of the warnings, the job's log holds every record line (a test named twice is commented once)
    const reads = morePastWarnings(annotations) ? [recordsInLog(await gh(["api", `repos/${repo}/actions/jobs/${job.id}/logs`]))] : annotations.map(recordsOf);
    for (const read of reads) {
      records.push(...read.records);
      unreadable += read.unreadable;
    }
  }
  if (unreadable > 0) console.log(`::warning title=Unreadable flake record::${unreadable} record lines of run ${run} are in no shape this script reads.`);
  if (records.length === 0) {
    console.log(`No flake recorded in run ${run}, attempt ${attempt}.`);
    return;
  }
  const commentsOf = async (number: number): Promise<IssueComment[]> =>
    (JSON.parse(await gh(["api", `repos/${repo}/issues/${number}/comments?per_page=100`, "--paginate", "--slurp"])) as IssueComment[][]).flat();
  const open: ListedIssue[][] = JSON.parse(await gh(["api", `repos/${repo}/issues?state=open&per_page=100`, "--paginate", "--slurp"]));
  const action = issueAction(open.flat(), ISSUE_TITLE);
  let fresh = newFlakes(records, seenKeys(action.kind === "update" ? await commentsOf(action.number) : []));
  console.log(`Run ${run}: ${records.length} flake records, ${fresh.length} tests not commented on yet.`);
  if (fresh.length === 0) return;
  if (values["dry-run"]) {
    if (action.kind === "create") console.log(`Would create an issue titled "${ISSUE_TITLE}" (opened by ${ISSUE_AUTHOR}) with this body:\n${ISSUE_BODY}\n`);
    for (const { record, key, test } of fresh) console.log(`Would comment:\n${commentBody(record, key, test, repo)}\n`);
    return;
  }
  // a write is not repeated on a server error: it may have been done
  let number = action.kind === "update" ? action.number : 0;
  if (action.kind === "create") {
    const created = (JSON.parse(await gh(["api", "-X", "POST", `repos/${repo}/issues`, "--input", "-"], { attempts: 1, input: JSON.stringify({ title: ISSUE_TITLE, body: ISSUE_BODY }) })) as { number: number }).number;
    // another run's reporter may have opened one at the same time: every reporter then comments on the oldest, and
    // closes its own if that is not the one, after reading what the oldest already holds
    const reread: ListedIssue[][] = JSON.parse(await gh(["api", `repos/${repo}/issues?state=open&per_page=100`, "--paginate", "--slurp"]));
    number = oldestIssue(reread.flat(), created);
    if (number !== created) {
      await gh(["api", "-X", "PATCH", `repos/${repo}/issues/${created}`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ state: "closed", state_reason: "not_planned", body: `${ISSUE_BODY}\n\nOpened at the same time as #${number}, which tracks these flakes.` }) });
      console.log(`Closed #${created}, opened at the same time as #${number}`);
      fresh = newFlakes(records, seenKeys(await commentsOf(number)));
    }
  }
  // two reporters that read the issue at the same moment may both comment on one test: a rare repeat that loses nothing,
  // accepted rather than coordinated
  for (const { record, key, test } of fresh) {
    await gh(["api", "-X", "POST", `repos/${repo}/issues/${number}/comments`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ body: commentBody(record, key, test, repo) }) });
  }
  console.log(`Commented ${fresh.length} times on https://github.com/${repo}/issues/${number}`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
