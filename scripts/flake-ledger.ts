/**
 * The flake ledger: one issue per flaky test, labelled LEDGER_LABEL and an owner lane's label, and one comment per
 * sighting that carries the sighting as a JSON line (test, run, attempt, runner, host type, CPU throttling, memory
 * stalls). It is the one store of flaky tests; nothing else keeps them.
 *   bun scripts/flake-ledger.ts record --repo owner/name --run <id> [--attempt <n>] [--dry-run]
 *       what one CI or soak run of the repository saw (scripts/flake-runs.ts), once that run ended
 *       (.github/workflows/queue-flakes.yml)
 *   bun scripts/flake-ledger.ts week [--repo owner/name] [--days 7]
 *       the sightings of the last days, grouped by test and by host type
 *   bun scripts/flake-ledger.ts soak [--repo owner/name] [--days 7]
 *       soak runs of main a day, and the flaky tests the soak saw first, a day
 *   bun scripts/flake-ledger.ts daily --repo owner/name [--dry-run]
 *       rewrites the daily report issue (pinned): the flaky tests to fix and those fixed, watching (toFix), taken flakes
 *       older than STALE_HOURS with no linked pull request, then the week
 *       (.github/workflows/ci-flakes.yml)
 *   bun scripts/flake-ledger.ts import-log <flakes.log | -> --repo owner/name [--dry-run]
 *   bun scripts/flake-ledger.ts import-issue <number> --repo owner/name [--close] [--dry-run]
 *       fold pr-merge's flakes.log and the old merge queue tracking issue in; run by queue-flakes.yml's dispatch, so
 *       that the workflow's token opens every ledger issue
 *
 * A test is keyed by `<file> > <test>`; a file with more than MAX_TESTS_A_SIGHTING failed tests in one record is one
 * sighting of the file (it crashed or hung, rather than flaked test by test), and a job that failed with no failed file
 * named is keyed by `job: <name>`.
 *
 * Trust: a record is text the run's own code wrote, so where a sighting comes from (run, attempt, event, commit,
 * runner, time) is GitHub's answer, and the record gives only its test and numbers, in their checked shape
 * (scripts/flake-runs.ts). A ledger issue is one the workflow's token opened (BOT), with the label and the key's mark;
 * a sighting is read only from the last marked block of a comment of BOT or a maintainer. A run records the sightings
 * of at most MAX_TESTS_A_RUN tests, the first by name, so that a bad day cannot flood the tracker and a replay of the
 * run writes exactly what is missing; a sighting already on its issue (same test, run and attempt) is not written again.
 * Two runs that open an issue for one test at once both keep the older one, and each closes its own newer one.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { gh } from "./ci-flakes.ts";
import { failedFilesInLog, mergeRecords, morePastWarnings, recordsInLog, recordsOf, rerunPasses, resourcesInLog, type Annotation, type Job } from "./flake-runs.ts";
import { workflowData, type FlakeRecord } from "./queue-flakes.ts";
import type { Resources } from "./runner-resources.ts";

export const LEDGER_LABEL = "flake";
export const OWNER_LABEL = "lane: flakes";
export const BOT = "github-actions[bot]";
export const REPORT_TITLE = "Flake ledger: daily report";
export const STALE_HOURS = 72;
export const MAX_TESTS_A_SIGHTING = 3;
export const MAX_TESTS_A_RUN = 20;
const MAX_LOG_READS = 10;
const MAX_REPORT = 60_000;
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const MAX_CELL = 160;

export type Source = "ci" | "soak" | "job-rerun" | "pr-merge-log" | "queue-issue";

export interface Sighting {
  readonly test: string;
  readonly file: string | null;
  readonly suite: string;
  /**
   * what the test did when run again: passed (a flake), failed or not-rerun (a soak run records those), its job passed
   * rerun, or reported by hand on the old tracking issue
   */
  readonly retry: "passed" | "failed" | "not-rerun" | "job-rerun" | "reported";
  /** a soak's property-test seed, `<variable>=<value>`: the file's issue, and this, replays the failure */
  readonly seed?: string | null;
  /** the comment a sighting folded in from the old tracking issue came from, and every one when several made it */
  readonly link?: string | null;
  readonly links?: readonly string[];
  /** the failed tests of a file-level sighting, at most 10 of `testCount` */
  readonly tests: readonly string[];
  readonly testCount?: number;
  readonly run: string | null;
  readonly attempt: number | null;
  readonly event: string | null;
  readonly sha: string | null;
  readonly runner: string | null;
  readonly hostType: string;
  readonly throttledPercent: number | null;
  readonly memorySomeSeconds: number | null;
  readonly memoryFullSeconds: number | null;
  readonly memoryScope?: "cgroup" | "host" | null;
  readonly infraSuspect: boolean;
  readonly source: Source;
  readonly at: string;
}

/** Where a sighting was seen, as GitHub says it. */
export interface Origin {
  readonly run: string | null;
  readonly attempt: number | null;
  readonly event: string | null;
  readonly sha: string | null;
  readonly runner: string | null;
  readonly at: string;
}

export function hostType(runner: string | null): string {
  if (runner === null || runner === "") return "unknown";
  if (/^GitHub Actions \d+$/.test(runner)) return "hosted";
  if (/^vm-pen-cc-\d+$/.test(runner)) return "pen-vm";
  if (/ThinkStation-P620/.test(runner)) return "p620";
  if (/System-Product-Name/.test(runner)) return "old-desktop";
  if (/^herdr-ci-ovis-parts-/.test(runner)) return "hosthatch";
  if (/^eamac/.test(runner)) return "eamac";
  if (/winvm/.test(runner)) return "winvm";
  return "other";
}

const fromResources = (resources: Resources | null) => ({
  throttledPercent: resources?.throttledPercent ?? null,
  memorySomeSeconds: resources?.memorySomeSeconds ?? null,
  memoryFullSeconds: resources?.memoryFullSeconds ?? null,
  memoryScope: resources?.memoryScope ?? null,
  infraSuspect: resources?.infraSuspect ?? false,
});

const fromOrigin = (origin: Origin) => ({ ...origin, hostType: hostType(origin.runner) });

/** A record's sightings: one per failed test, or one of the whole file when it named none or more than MAX_TESTS_A_SIGHTING. */
export function sightingsOf(record: FlakeRecord, source: Source, origin: Origin): Sighting[] {
  const base = { file: record.file, suite: record.suite, retry: record.retry, ...fromOrigin(origin), ...fromResources(record.resources), source };
  // a seeded property test is one issue whatever seed broke it; the seed, and the tests it failed, are the sighting's
  if (record.seed !== undefined) return [{ ...base, test: record.file, tests: record.tests.slice(0, 10), testCount: record.tests.length, seed: record.seed }];
  if (record.tests.length === 0 || record.tests.length > MAX_TESTS_A_SIGHTING) return [{ ...base, test: record.file, tests: record.tests.slice(0, 10), testCount: record.tests.length }];
  return record.tests.map((test) => ({ ...base, test: `${record.file} > ${test}`, tests: [test] }));
}

/**
 * A job that failed and passed when rerun: one sighting per file its log names as failed, or one of the job; a file
 * the failed attempt already recorded (`recorded`) is that record's sighting and is not counted twice.
 */
export function jobRerunSightings(job: Job, log: string, origin: Origin, recorded: ReadonlySet<string> = new Set()): Sighting[] {
  const failed = failedFilesInLog(log);
  const files = failed.filter((file) => !recorded.has(file));
  const base = { suite: "job", retry: "job-rerun" as const, tests: [], ...fromOrigin(origin), ...fromResources(resourcesInLog(log)), source: "job-rerun" as const };
  // file evidence from either source: a strict lane's flaky browser script is recorded, though its log says FLAKY, not FAILED
  if (recorded.size > 0 && files.length === 0) return [];
  if (files.length === 0 || files.length > MAX_TESTS_A_SIGHTING) return [{ ...base, test: `job: ${job.name}`, file: null }];
  return files.map((file) => ({ ...base, test: file, file }));
}

const MARK = /^<!-- flake-ledger: ([^\s>]+) -->$/m;
const SIGHTING_MARK = "<!-- flake-sighting -->";
export const issueMark = (test: string): string => `<!-- flake-ledger: ${encodeURIComponent(test)} -->`;

/** The test an issue's body keys, read from the mark on a line of its own (a quoted name cannot pass for one). */
export function keyOf(body: string | null): string | null {
  const match = MARK.exec(body ?? "");
  if (!match) return null;
  try { return decodeURIComponent(match[1]!); } catch { return null; }
}

/** Text as a code span: one line, no backtick, at most MAX_CELL characters. */
function code(value: string): string {
  const line = value.replace(/\s+/g, " ").replaceAll("`", "'").trim();
  return `\`${line.length > MAX_CELL ? `${line.slice(0, MAX_CELL - 3)}...` : line}\``;
}

export const issueTitle = (test: string): string => {
  const line = test.replace(/\s+/g, " ").trim();
  return `Flaky: ${line.length > 200 ? `${line.slice(0, 197)}...` : line}`;
};

const OUTCOME = {
  passed: "failed, then passed when run again",
  failed: "failed, and failed again when run again",
  "not-rerun": "failed, and was not run again",
  "job-rerun": "failed, and its job passed when rerun",
  reported: "was reported flaky by hand on the old tracking issue",
} as const;
// where, only as the run's metadata says (a soak run is read only when it is main's, scripts/flake-ledger.ts runSightings)
const outcome = (sighting: Sighting): string => `${OUTCOME[sighting.retry]}${sighting.source === "soak" ? " in a soak run of main" : ""}`;

export function issueBody(sighting: Sighting): string {
  return [
    `${code(sighting.test)} ${outcome(sighting)}. It is tracked here: each sighting is a comment below, with its run, runner and the runner's CPU throttling and memory stalls.`,
    "",
    "Fix the race in the test or the app in a pull request of its own that links this issue and waits on the exact state the test needs, never a fixed sleep; close this issue when it merges. A sighting marked infra-suspect ran on a runner throttled over 5% of the time, so the runner may be to blame too.",
    "",
    issueMark(sighting.test),
  ].join("\n");
}

export function commentBody(sighting: Sighting, repo: string): string {
  const runPage = new RegExp(`^https://github\\.com/${repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/actions/runs/\\d+(?:/attempts/\\d+)?$`);
  const run = sighting.run === null ? "-" : runPage.test(sighting.run) ? sighting.run : code(sighting.run);
  const throttle = sighting.throttledPercent === null ? "CPU throttling not reported" : `CPU throttled ${sighting.throttledPercent}%`;
  const memory = sighting.memorySomeSeconds === null ? "memory stalls not reported" : `${sighting.memoryScope === "host" ? "the host's " : ""}memory stalls ${sighting.memorySomeSeconds}s`;
  const count = sighting.testCount ?? sighting.tests.length;
  return [
    `Seen in ${run} (attempt ${sighting.attempt ?? "-"}, ${sighting.event === null ? "-" : code(sighting.event)}): ${outcome(sighting)}.${sighting.link ? ` From ${sighting.link}.` : ""} Runner ${sighting.runner === null ? "-" : code(sighting.runner)} (${sighting.hostType}); as it reported them, ${throttle}; ${memory}.${sighting.infraSuspect ? " **infra-suspect**" : ""}`,
    ...(sighting.seed ? ["", `Seed: ${code(sighting.seed)}; run the file again with it to replay the inputs.`] : []),
    ...(count > 1 || sighting.seed ? ["", `Failed tests: ${sighting.tests.map(code).join(", ")}${count > sighting.tests.length ? `, and ${count - sighting.tests.length} more` : ""}`] : []),
    "",
    SIGHTING_MARK,
    "```json",
    JSON.stringify(sighting),
    "```",
  ].join("\n");
}

export interface IssueComment {
  readonly body: string | null;
  readonly user: { readonly login: string } | null;
  readonly author_association?: string;
}

const trusted = (comment: IssueComment): boolean => comment.user?.login === BOT || TRUSTED.has(comment.author_association ?? "");

// the block commentBody ends a comment with: the mark and the fence on lines of their own, the JSON on one line between
// (JSON keeps a string's line breaks escaped, so text inside it cannot end a line there)
const SIGHTING_BLOCK = new RegExp(`\\n${SIGHTING_MARK}\\n\`\`\`json\\n([^\\n]+)\\n\`\`\`\\s*$`);

const RETRIES: readonly string[] = ["passed", "failed", "not-rerun", "job-rerun", "reported"];
const SOURCES: readonly string[] = ["ci", "soak", "job-rerun", "pr-merge-log", "queue-issue"];
const str = (value: unknown): boolean => typeof value === "string";
const strOrNull = (value: unknown): boolean => value === null || typeof value === "string";
const numOrNull = (value: unknown): boolean => value === null || (typeof value === "number" && Number.isFinite(value));
const absentOr = (value: unknown, check: (value: unknown) => boolean): boolean => value === undefined || check(value);

/** Whether a stored block has a sighting's shape. */
export function isSighting(value: unknown): value is Sighting {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return str(v["test"]) && strOrNull(v["file"]) && str(v["suite"]) && RETRIES.includes(v["retry"] as string) && Array.isArray(v["tests"]) && (v["tests"] as unknown[]).every(str)
    && strOrNull(v["run"]) && numOrNull(v["attempt"]) && strOrNull(v["event"]) && strOrNull(v["sha"]) && strOrNull(v["runner"]) && str(v["hostType"])
    && numOrNull(v["throttledPercent"]) && numOrNull(v["memorySomeSeconds"]) && numOrNull(v["memoryFullSeconds"]) && typeof v["infraSuspect"] === "boolean"
    && SOURCES.includes(v["source"] as string) && str(v["at"]) && !Number.isNaN(Date.parse(v["at"] as string))
    && absentOr(v["memoryScope"], (scope) => scope === null || scope === "cgroup" || scope === "host")
    && absentOr(v["testCount"], (count) => Number.isInteger(count) && (count as number) >= 0)
    && absentOr(v["seed"], strOrNull) && absentOr(v["link"], strOrNull) && absentOr(v["links"], (links) => Array.isArray(links) && links.every(str));
}

/**
 * The sightings an issue's comments carry: the block a comment of the workflow's token or a maintainer ends with, when
 * it has a sighting's shape and is of the issue's own test (`key`).
 */
export function sightingsIn(comments: readonly IssueComment[], key: string | null = null): Sighting[] {
  return comments.filter(trusted).flatMap(({ body }) => {
    const json = SIGHTING_BLOCK.exec(body ?? "")?.[1];
    if (json === undefined) return [];
    try {
      const value: unknown = JSON.parse(json);
      return isSighting(value) && (key === null || value.test === key) ? [value] : [];
    } catch { return []; }
  });
}

/** One sighting is one test seen in one attempt of one run, whatever the outcome it was written with. */
const sameSighting = (a: Sighting, b: Sighting): boolean =>
  a.test === b.test && (a.run ?? a.link ?? null) === (b.run ?? b.link ?? null) && a.attempt === b.attempt && (a.seed ?? null) === (b.seed ?? null);

/** What a twin's body ends with once it is closed (the workflow's own footer, nothing a test's name can put there): a later run takes it for no twin again. */
const TWIN_MARK = "Opened at the same time as #";
const TWIN_FOOTER = /\n\nOpened at the same time as #\d+, which tracks this test\.$/;

export interface LedgerIssue {
  readonly number: number;
  readonly state: "open" | "closed";
  readonly title: string;
  readonly body: string | null;
  readonly created_at: string;
  readonly user: { readonly login: string } | null;
  readonly labels: readonly { readonly name: string }[];
  readonly pull_request?: unknown;
}

/** An issue of the ledger: opened by the workflow's token, labelled, not a pull request, with a key's mark. */
export const owned = (issue: LedgerIssue): boolean =>
  issue.user?.login === BOT && issue.pull_request === undefined && issue.labels.some((label) => label.name === LEDGER_LABEL) && keyOf(issue.body) !== null;

/** Each test's issue: the oldest the ledger owns. */
export function issueByTest(issues: readonly LedgerIssue[]): Map<string, LedgerIssue> {
  const byTest = new Map<string, LedgerIssue>();
  for (const issue of [...issues].filter(owned).sort((a, b) => a.number - b.number)) {
    const test = keyOf(issue.body)!;
    if (!byTest.has(test)) byTest.set(test, issue);
  }
  return byTest;
}

/**
 * The sightings a run records: those of the first `cap` tests by name (all with no cap), each test's in a fixed order,
 * so that the same run gives the same set however often it is recorded; and how many sightings were left out.
 */
export function accepted(sightings: readonly Sighting[], cap = MAX_TESTS_A_RUN): { sightings: Sighting[]; dropped: number } {
  // code-unit order: localeCompare can call two different names equal
  const unit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const order = (a: Sighting, b: Sighting): number => unit(a.test, b.test) || unit(a.run ?? "", b.run ?? "") || (a.attempt ?? 0) - (b.attempt ?? 0) || unit(a.at, b.at);
  const sorted = [...sightings].sort(order);
  const tests = [...new Set(sorted.map((sighting) => sighting.test))].slice(0, cap);
  const kept = sorted.filter((sighting) => tests.includes(sighting.test));
  const unique = kept.filter((sighting, index) => kept.findIndex((other) => sameSighting(other, sighting)) === index);
  return { sightings: unique, dropped: sightings.length - kept.length };
}

/** The sightings an issue does not hold yet. */
export const missing = (sightings: readonly Sighting[], held: readonly Sighting[]): Sighting[] =>
  sightings.filter((sighting) => !held.some((other) => sameSighting(other, sighting)));

/** A GitHub call: gh's arguments, and what it gives back; `maxBytes` stops reading a response past that many bytes. */
export type Api = (args: string[], options?: { attempts?: number; input?: string; maxBytes?: number }) => Promise<string>;

/** gh itself; a response read up to `maxBytes` ends gh there and says so with a last line, which no record line is. */
export const githubApi: Api = async (args, options = {}) => {
  if (options.maxBytes === undefined) return gh(args, options);
  const child = Bun.spawn(["gh", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  // drained alongside, so that a full stderr pipe cannot hold gh before it closes stdout
  const errors = new Response(child.stderr).text();
  const reader = child.stdout.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let cut = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (size > options.maxBytes) { cut = true; child.kill("SIGKILL"); break; }
  }
  const [stderr, code] = await Promise.all([errors, child.exited]);
  if (!cut && code !== 0) throw new Error(stderr.trim() || `gh exited ${code}`);
  return Buffer.concat(chunks).toString("utf8") + (cut ? "\n" + CUT_MARK : "");
};
export const CUT_MARK = "flake-ledger: the log was cut";
const MAX_LOG_BYTES = 32 * 1024 * 1024;

const pages = async <T>(api: Api, path: string): Promise<T[]> => (JSON.parse(await api(["api", path, "--paginate", "--slurp"])) as T[][]).flat();

export async function ledgerIssues(repo: string, api: Api = githubApi): Promise<LedgerIssue[]> {
  return (await pages<LedgerIssue>(api, `repos/${repo}/issues?labels=${encodeURIComponent(LEDGER_LABEL)}&state=all&creator=${encodeURIComponent(BOT)}&per_page=100`)).filter(owned);
}

const commentsOf = (api: Api, repo: string, number: number, since?: string): Promise<IssueComment[]> =>
  pages<IssueComment>(api, `repos/${repo}/issues/${number}/comments?per_page=100${since ? `&since=${since}` : ""}`);

async function ensureLabels(api: Api, repo: string): Promise<void> {
  const have = new Set((await pages<{ name: string }>(api, `repos/${repo}/labels?per_page=100`)).map((label) => label.name));
  const wanted = [[LEDGER_LABEL, "d93f0b", "A test that failed and then passed when run again (scripts/flake-ledger.ts)"], [OWNER_LABEL, "c5def5", "Owned by the lane that fixes flaky tests"]];
  for (const [name, color, description] of wanted) {
    if (have.has(name!)) continue;
    // another run may have made it since the list was read: that one answer, and no other, is fine
    try { await api(["api", "-X", "POST", `repos/${repo}/labels`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ name, color, description }) }); }
    catch (error) { if (!/already_exists/.test(String(error))) throw error; }
  }
}

/** A name for a log line: JSON-quoted, so that a test name holding a line break cannot start a workflow command. */
const shown = (text: string): string => JSON.stringify(text);

/** Closes a test's issue as the ledger's storage: it holds the test's sightings until a lane takes the test. */
async function closeAsStorage(api: Api, repo: string, number: number, log: (line: string) => void): Promise<void> {
  await api(["api", "-X", "PATCH", `repos/${repo}/issues/${number}`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ state: "closed", state_reason: "not_planned" }) });
  log(`Closed #${number}: it holds the test's sightings until a lane takes it`);
}
const warn = (log: (line: string) => void, title: string, message: string): void => log(`::warning title=${title}::${workflowData(message)}`);

/**
 * Records `sightings` in the ledger, within the run's cap unless `cap` is null (an import): opens an issue for each new
 * test and closes it at once, since a test's issue is the ledger's storage and stays closed until a lane takes the test
 * (that lane reopens it; the daily report lists the tests to fix); keeps each test's oldest issue and closes the newer
 * twins two runs opened at once (also ones an earlier run failed to close); and comments each sighting its issue lacks,
 * open or closed. A write is not
 * repeated on a server error (it may have been done); one that fails, or an issue whose comments cannot be read, does
 * not stop the others, and the count of such failures is returned.
 */
export async function record(repo: string, sightings: readonly Sighting[], options: { dryRun: boolean; cap: number | null }, log: (line: string) => void = console.log, api: Api = githubApi): Promise<number> {
  const { sightings: chosen, dropped } = accepted(sightings, options.cap ?? Number.POSITIVE_INFINITY);
  if (dropped > 0) warn(log, "Flake ledger cap", `${dropped} sightings of tests past the first ${options.cap} by name were not recorded; recording this run again records nothing more.`);
  if (chosen.length === 0) { log("No sighting to record."); return 0; }
  const tests = [...new Set(chosen.map((sighting) => sighting.test))];
  let issues = await ledgerIssues(repo, api);
  const fresh = tests.filter((test) => !issueByTest(issues).has(test));
  if (options.dryRun) {
    for (const test of fresh) log(`Would open an issue for ${shown(test)}`);
    for (const test of tests.filter((name) => !fresh.includes(name))) log(`Would comment on #${issueByTest(issues).get(test)!.number} (${shown(test)})`);
    return 0;
  }
  let failures = 0;
  const attempt = async (what: string, write: () => Promise<void>): Promise<boolean> => {
    try { await write(); return true; } catch (error) { failures++; warn(log, "Flake ledger write failed", `${what}: ${error instanceof Error ? error.message : String(error)}`); return false; }
  };
  const opened: LedgerIssue[] = [];
  if (fresh.length > 0) {
    await attempt("labels", () => ensureLabels(api, repo));
    for (const test of fresh) {
      const first = chosen.find((sighting) => sighting.test === test)!;
      await attempt(`open an issue for ${shown(test)}`, async () => {
        const made = JSON.parse(await api(["api", "-X", "POST", `repos/${repo}/issues`, "--input", "-"], { attempts: 1, input: JSON.stringify({ title: issueTitle(test), body: issueBody(first), labels: [LEDGER_LABEL, OWNER_LABEL] }) })) as LedgerIssue;
        opened.push(made);
        log(`Opened #${made.number} for ${shown(test)}`);
      });
      const made = opened.find((issue) => keyOf(issue.body) === test);
      // a close that fails leaves it open, but no lane's: the next sighting of the test closes it
      if (made !== undefined) await attempt(`close #${made.number}`, () => closeAsStorage(api, repo, made.number, log));
    }
    // another run may have opened one for the same test meanwhile; the list may not show ours yet, so ours is added
    const listed = await ledgerIssues(repo, api);
    issues = [...listed, ...opened.filter((made) => owned(made) && !listed.some((issue) => issue.number === made.number))];
  }
  const byTest = issueByTest(issues);
  for (const test of tests) {
    const kept = byTest.get(test);
    if (kept === undefined) continue;
    // a twin is one not yet marked as such: every issue but a taken one is closed, so its state tells nothing
    for (const twin of issues.filter((issue) => owned(issue) && keyOf(issue.body) === test && issue.number > kept.number && !TWIN_FOOTER.test(issue.body ?? ""))) {
      // its sightings go to the issue kept first, so that each counts once; a twin either history of which cannot be read stays
      let moved: Sighting[] | null = null;
      await attempt(`read #${twin.number} and #${kept.number}`, async () => {
        const fromTwin = sightingsIn(await commentsOf(api, repo, twin.number), test);
        moved = missing(fromTwin, opened.some((made) => made.number === kept.number) ? [] : sightingsIn(await commentsOf(api, repo, kept.number), test));
      });
      if (moved === null) continue;
      let all = true;
      for (const sighting of moved as Sighting[]) {
        all = await attempt(`move a sighting of #${twin.number} to #${kept.number}`, async () => {
          await api(["api", "-X", "POST", `repos/${repo}/issues/${kept.number}/comments`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ body: commentBody(sighting, repo) }) });
        }) && all;
      }
      if (!all) continue;
      await attempt(`close #${twin.number}`, async () => {
        await api(["api", "-X", "PATCH", `repos/${repo}/issues/${twin.number}`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ state: "closed", state_reason: "not_planned", body: `${twin.body ?? ""}\n\n${TWIN_MARK}${kept.number}, which tracks this test.` }) });
        log(`Closed #${twin.number}, a twin of #${kept.number}`);
      });
    }
  }
  for (const test of tests) {
    const issue = byTest.get(test);
    if (issue === undefined) continue;
    let held: Sighting[] = [];
    // open, but taken by no lane (the workflow's own close after opening it failed, or it reopened it as it used to): closed
    if (issue.state === "open" && !opened.some((made) => made.number === issue.number)) {
      await attempt(`check who holds #${issue.number}`, async () => {
        if (heldByLane(await pages<TimelineEvent>(api, `repos/${repo}/issues/${issue.number}/timeline?per_page=100`)) === false) await closeAsStorage(api, repo, issue.number, log);
      });
    }
    if (!opened.some((made) => made.number === issue.number)) {
      // a sighting is never written without first knowing what the issue holds
      const read = await attempt(`read #${issue.number}`, async () => { held = sightingsIn(await commentsOf(api, repo, issue.number), test); });
      if (!read) continue;
    }
    const want = missing(chosen.filter((sighting) => sighting.test === test), held);
    if (want.length === 0) continue;
    for (const sighting of want) {
      await attempt(`comment on #${issue.number}`, async () => {
        await api(["api", "-X", "POST", `repos/${repo}/issues/${issue.number}/comments`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ body: commentBody(sighting, repo) }) });
        log(`Commented on #${issue.number}: ${shown(test)}`);
      });
    }
  }
  return failures;
}

interface RunInfo {
  readonly id: number;
  readonly name: string;
  readonly event: string;
  readonly head_sha: string;
  readonly head_branch: string | null;
  readonly created_at: string;
  readonly repository: { readonly full_name: string };
  readonly head_repository: { readonly full_name: string } | null;
}

/**
 * What one run of the repository saw: its jobs' records and, from its second attempt on, its jobs that passed rerun.
 * `partial` counts what could not be read whole (a job's warnings or log, a log past the budget, a record in no shape
 * the reader takes); what was read is still recorded.
 */
export async function runSightings(repo: string, runId: string, attempt: number, log: (line: string) => void = console.log, api: Api = githubApi): Promise<{ sightings: Sighting[]; partial: number; soak: boolean }> {
  const run = JSON.parse(await api(["api", `repos/${repo}/actions/runs/${runId}`])) as RunInfo;
  // a fork's run writes nothing into the ledger: its warnings and logs are text anyone could have written
  if (run.head_repository?.full_name !== repo || run.repository.full_name !== repo) return { sightings: [], partial: 0, soak: false };
  // a soak run is main's only (.github/workflows/soak.yml)
  const soak = run.name === "Soak";
  if (soak && (run.head_branch !== "main" || run.event !== "workflow_dispatch")) return { sightings: [], partial: 0, soak: false };
  const source: Source = soak ? "soak" : "ci";
  const jobsOf = async (n: number): Promise<Job[]> => (JSON.parse(await api(["api", `repos/${repo}/actions/runs/${runId}/attempts/${n}/jobs?per_page=100`, "--paginate", "--slurp"])) as { jobs: Job[] }[]).flatMap((page) => page.jobs);
  const origin = (job: Job, n: number): Origin => ({
    run: `https://github.com/${repo}/actions/runs/${runId}/attempts/${n}`, attempt: n, event: run.event, sha: run.head_sha, runner: job.runner_name,
    // the job's own end; a job GitHub gives none for is dated by its run
    at: job.completed_at ?? job.started_at ?? run.created_at,
  });
  let partial = 0;
  const note = (what: string, error?: unknown): void => { partial++; log(`${what}${error === undefined ? "" : `: ${error instanceof Error ? error.message : String(error)}`}`); };
  let logReads = 0;
  // each job's log once: its records and its FAILED lines come from the one download
  const logs = new Map<number, string | null>();
  const jobLog = async (job: Job): Promise<string | null> => {
    if (!logs.has(job.id)) logs.set(job.id, await downloadLog(job));
    return logs.get(job.id)!;
  };
  const downloadLog = async (job: Job): Promise<string | null> => {
    // a soak run of main reads every failed job's log whole: each of its parts is one, and its records are what it is for
    if (soak) return api(["api", `repos/${repo}/actions/jobs/${job.id}/logs`]);
    if (logReads >= MAX_LOG_READS) { note(`Job ${job.id}'s log was not read: ${MAX_LOG_READS} logs were read for this run`); return null; }
    logReads++;
    const text = await api(["api", `repos/${repo}/actions/jobs/${job.id}/logs`], { maxBytes: MAX_LOG_BYTES });
    if (text.endsWith(CUT_MARK)) note(`Job ${job.id}'s log was read to ${MAX_LOG_BYTES} bytes only`);
    return text;
  };
  // the warnings and the log are read apart: either one that can be read gives its records, whatever the other does
  const jobRecords = async (job: Job): Promise<FlakeRecord[]> => {
    const records: FlakeRecord[] = [];
    let unreadable = 0;
    let annotations: Annotation[] | null = null;
    try {
      // one page: GitHub keeps at most 50 annotations a check run
      annotations = JSON.parse(await api(["api", `repos/${repo}/check-runs/${job.id}/annotations?per_page=100`])) as Annotation[];
      for (const read of annotations.map(recordsOf)) { records.push(...read.records); unreadable += read.unreadable; }
    } catch (error) { note(`Job ${job.id}'s warnings could not be read`, error); }
    // past the warnings' room, or a failed soak job, which may have ended (timed out) before writing them; or warnings
    // that could not be read at all
    // a soak part cancelled or skipped before it started has no log to read, nor any record
    const neverStarted = soak && job.started_at === null && (job.conclusion === "cancelled" || job.conclusion === "skipped");
    if (!neverStarted && (annotations === null || morePastWarnings(annotations) || (soak && job.conclusion !== "success"))) {
      try {
        const text = await jobLog(job);
        // both channels, joined: a log cut short may hold fewer records than the warnings, a whole one holds them all
        if (text !== null) {
          const fromLog = recordsInLog(text);
          records.push(...fromLog.records);
          unreadable += fromLog.unreadable;
        }
      } catch (error) { note(`Job ${job.id}'s log could not be read`, error); }
    }
    if (unreadable > 0) note(`Job ${job.id} wrote ${unreadable} record lines in no shape the ledger reads`);
    return mergeRecords(records);
  };
  const sightings: Sighting[] = [];
  let current: Job[] = [];
  try { current = await jobsOf(attempt); } catch (error) { note(`The jobs of attempt ${attempt} could not be listed`, error); }
  for (const job of current) {
    try { sightings.push(...(await jobRecords(job)).flatMap((record) => sightingsOf(record, source, origin(job, attempt)))); }
    catch (error) { note(`Job ${job.id} could not be read`, error); }
  }
  if (attempt > 1) {
    let previous: Job[] = [];
    try { previous = await jobsOf(attempt - 1); } catch (error) { note(`The jobs of attempt ${attempt - 1} could not be listed`, error); }
    for (const job of rerunPasses(previous, current)) {
      try {
        const recorded = new Set((await jobRecords(job)).map((record) => record.file));
        const text = await jobLog(job);
        // a log cut short may not reach its FAILED lines: no job-wide sighting is made from what it lacks
        if (text !== null && text.endsWith(CUT_MARK) && failedFilesInLog(text).length === 0) note(`Job ${job.id}'s cut log names no failed file: no sighting was made of it`);
        else if (text !== null) sightings.push(...jobRerunSightings(job, text, origin(job, attempt - 1), recorded));
      } catch (error) { note(`Job ${job.id} of attempt ${attempt - 1} could not be read`, error); }
    }
  }
  return { sightings, partial, soak };
}

/** pr-merge's flakes.log, a line per job it reran: time, repository, run, attempt, job, file:line or -, head. */
export function logSightings(log: string, repo: string, repos: readonly string[]): Sighting[] {
  return log.split("\n").flatMap((line) => {
    const [at, from, run, attempt, job, place, sha] = line.split("\t");
    if (!at || !from || !run || !job || !repos.includes(from) || !/^\d+$/.test(run) || Number.isNaN(Date.parse(at))) return [];
    const file = place && place !== "-" ? place.replace(/:\d+$/, "") : null;
    const n = attempt && /^\d+$/.test(attempt) ? Number(attempt) : null;
    return [{
      test: file ?? `job: ${job}`, file, suite: "job", retry: "job-rerun" as const, tests: [], run: `https://github.com/${repo}/actions/runs/${run}${n ? `/attempts/${n}` : ""}`,
      attempt: n, event: null, sha: sha || null, runner: null, hostType: "unknown",
      throttledPercent: null, memorySomeSeconds: null, memoryFullSeconds: null, memoryScope: null, infraSuspect: false, source: "pr-merge-log" as const, at,
    }];
  });
}

export const LEGACY_TITLE = "Flaky tests seen in the merge queue";
const LEGACY_MARK = /^<!-- queue-flake:(.*?)-->$/m;
const BOT_LAYOUT = /^`[^`]+` \((unit|integration|browser)\) failed, then passed when run again, in a merge queue run\./;

/**
 * The old tracking issue's comments, back to sightings: every comment of the workflow's token or a maintainer that
 * holds a key mark is one entry, its test the mark's key as written (encoded by the token, often not by a hand), its
 * run the first run page of the repository it names, and its comment's link kept. Only the token's own layout is read
 * as a merge queue flake of a known suite; a hand-written one says only that it was reported. The token's entries of
 * one file and run are one sighting (a crashed file's tests), as sightingsOf makes them. `unresolved` lists the links
 * of marked comments whose key is empty, which keep the issue from being closed.
 */
export function queueIssueSightings(comments: readonly (IssueComment & { readonly created_at: string; readonly html_url?: string })[], repo: string): { sightings: Sighting[]; unresolved: string[]; marked: number } {
  const runPage = new RegExp(`https://github\\.com/${repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/actions/runs/\\d+(?:/attempts/\\d+)?`);
  const unresolved: string[] = [];
  let marked = 0;
  const entries = comments.filter(trusted).flatMap((comment) => {
    const text = comment.body ?? "";
    const mark = LEGACY_MARK.exec(text)?.[1];
    if (mark === undefined) return [];
    marked++;
    let key = mark.trim();
    try { key = decodeURIComponent(key); } catch { /* written by hand: kept as written */ }
    if (key === "") { unresolved.push(comment.html_url ?? "(a comment with no link)"); return []; }
    const split = key.indexOf(" > ");
    const layout = comment.user?.login === BOT ? BOT_LAYOUT.exec(text) : null;
    return [{
      file: split < 0 ? key : key.slice(0, split), test: split < 0 ? null : key.slice(split + 3), suite: layout?.[1] ?? null,
      run: runPage.exec(text)?.[0] ?? null, runner: /^- Runner: `([^`]*)`/m.exec(text)?.[1] ?? null, at: comment.created_at, link: comment.html_url ?? null,
    }];
  });
  const sightings: Sighting[] = [];
  const grouped = new Map<string, typeof entries>();
  for (const entry of entries) {
    if (entry.suite === null) {
      const n = /\/attempts\/(\d+)$/.exec(entry.run ?? "")?.[1];
      sightings.push({
        test: entry.test === null ? entry.file : `${entry.file} > ${entry.test}`, file: entry.file, suite: "unknown", retry: "reported", tests: entry.test === null ? [] : [entry.test],
        run: entry.run, attempt: n ? Number(n) : null, event: null, sha: null, runner: entry.runner, hostType: hostType(entry.runner),
        throttledPercent: null, memorySomeSeconds: null, memoryFullSeconds: null, memoryScope: null, infraSuspect: false, source: "queue-issue", at: entry.at, link: entry.link,
      });
      continue;
    }
    const key = `${entry.file}\n${entry.run}`;
    grouped.set(key, [...(grouped.get(key) ?? []), entry]);
  }
  for (const group of grouped.values()) {
    const first = group[0]!;
    const n = /\/attempts\/(\d+)$/.exec(first.run ?? "")?.[1];
    const record: FlakeRecord = {
      suite: first.suite as FlakeRecord["suite"], file: first.file, tests: group.flatMap((entry) => (entry.test === null ? [] : [entry.test])), retry: "passed",
      run: first.run, attempt: n ? Number(n) : null, event: "merge_group", sha: null, runner: first.runner, job: null, resources: null,
    };
    const links = group.flatMap((entry) => (entry.link === null ? [] : [entry.link]));
    sightings.push(...sightingsOf(record, "queue-issue", { run: first.run, attempt: n ? Number(n) : null, event: "merge_group", sha: null, runner: first.runner, at: first.at })
      .map((sighting) => {
        // a test's own comment, or every comment of a file seen whole
        const own = sighting.tests.length === 1 && sighting.test !== sighting.file ? group.find((entry) => entry.test === sighting.tests[0])?.link ?? first.link : first.link;
        return { ...sighting, link: own, ...(sighting.test === sighting.file && links.length > 1 ? { links } : {}) };
      }));
  }
  return { sightings, unresolved, marked };
}

export interface Grouped {
  readonly key: string;
  readonly sightings: number;
  readonly infraSuspect: number;
  readonly others: readonly string[];
}

/** The sightings since `since`, grouped by test (with the host types each was seen on) and by host type (with its tests). */
export function weekGroups(sightings: readonly Sighting[], since: string, until?: string): { byTest: Grouped[]; byHost: Grouped[] } {
  // instants, not strings: GitHub's whole seconds and a clock's milliseconds sort apart as text
  const from = Date.parse(since);
  const to = until === undefined ? Number.POSITIVE_INFINITY : Date.parse(until);
  const recent = sightings.filter((sighting) => { const at = Date.parse(sighting.at); return at >= from && at <= to; });
  const group = (key: (sighting: Sighting) => string, other: (sighting: Sighting) => string): Grouped[] => {
    const map = new Map<string, Sighting[]>();
    for (const sighting of recent) map.set(key(sighting), [...(map.get(key(sighting)) ?? []), sighting]);
    return [...map].map(([name, list]) => ({ key: name, sightings: list.length, infraSuspect: list.filter((s) => s.infraSuspect).length, others: [...new Set(list.map(other))].sort() }))
      .sort((a, b) => b.sightings - a.sightings || a.key.localeCompare(b.key));
  };
  return { byTest: group((s) => s.test, (s) => s.hostType), byHost: group((s) => s.hostType, (s) => s.test) };
}

export interface Stale {
  readonly number: number;
  readonly test: string;
  readonly openedAt: string;
  readonly owner: string;
}

/** Open ledger issues opened (or last reopened) more than STALE_HOURS before `now` that no pull request of the repository has linked since. */
export function staleItems(issues: readonly { readonly issue: LedgerIssue; readonly openedAt: string; readonly linked: boolean }[], now: number): Stale[] {
  return issues.filter(({ issue, openedAt, linked }) => issue.state === "open" && !linked && now - Date.parse(openedAt) > STALE_HOURS * 3_600_000)
    .map(({ issue, openedAt }) => ({ number: issue.number, test: keyOf(issue.body) ?? issue.title, openedAt, owner: issue.labels.map((label) => label.name).find((name) => name.startsWith("lane:")) ?? "-" }))
    .sort((a, b) => a.openedAt.localeCompare(b.openedAt));
}

interface TimelineEvent {
  readonly event: string;
  readonly created_at?: string;
  readonly actor?: { readonly login: string } | null;
  readonly source?: { readonly issue?: { readonly state: string; readonly repository_url?: string; readonly pull_request?: { readonly merged_at: string | null } } };
}

/** When the latest pull request of `repo` that referred to the issue merged, or null: the test's fix, as far as the issue knows. */
export function fixedAt(timeline: readonly TimelineEvent[], repo: string): string | null {
  return timeline.flatMap((event) => event.event === "cross-referenced" && event.source?.issue?.repository_url === `https://api.github.com/repos/${repo}` && event.source.issue.pull_request?.merged_at
    ? [event.source.issue.pull_request.merged_at] : []).sort().at(-1) ?? null;
}

/**
 * Whether a lane took the open issue: someone other than the workflow reopened it last (true). One the workflow left open
 * (its close after opening it failed) or reopened (as the ledger did before its issues stayed closed) is no lane's
 * (false). A reopening that names no one cannot be told (null): the issue is left as it is, and counted as no one's claim.
 */
export function heldByLane(timeline: readonly TimelineEvent[]): boolean | null {
  const last = timeline.filter((event) => event.event === "reopened").sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? "")).at(-1);
  if (last === undefined) return false;
  const who = last.actor?.login;
  return who === undefined ? null : who !== BOT;
}

/**
 * When the issue was last opened, and whether a pull request of `repo` that is open or merged has referred to it since
 * then: a mention from another repository, or the fix of an earlier time it was open, does not count.
 */
export function openedAndLinked(issue: LedgerIssue, timeline: readonly TimelineEvent[], repo: string): { openedAt: string; linked: boolean } {
  const reopened = timeline.filter((event) => event.event === "reopened" && event.created_at).map((event) => event.created_at!).sort().at(-1);
  const openedAt = reopened ?? issue.created_at;
  const linked = timeline.some((event) => event.event === "cross-referenced" && (event.created_at ?? "") >= openedAt
    && event.source?.issue?.pull_request !== undefined && event.source.issue.repository_url === `https://api.github.com/repos/${repo}`
    && (event.source.issue.state === "open" || Boolean(event.source.issue.pull_request.merged_at)));
  return { openedAt, linked };
}

export interface SoakDay {
  readonly day: string;
  readonly runs: number;
  readonly failedRuns: number;
  /** runs cancelled before they finished (for a merge queue job, or by hand): not counted in `runs` */
  readonly cancelledRuns: number;
  readonly newFlakes: number;
}

/**
 * The soak runs of each day of the last `days` (UTC), and the tests whose earliest sighting in those days was a soak
 * run's that day: one a pull request's run saw before, in the same days, does not count as the soak's.
 */
export function soakDays(runs: readonly { readonly created_at: string; readonly conclusion: string | null }[], sightings: readonly Sighting[], days: number, now: number): SoakDay[] {
  const first = new Map<string, Sighting>();
  for (const sighting of sightings) {
    const seen = first.get(sighting.test);
    if (seen === undefined || sighting.at < seen.at) first.set(sighting.test, sighting);
  }
  return Array.from({ length: days }, (_, back) => new Date(now - (days - 1 - back) * 86_400_000).toISOString().slice(0, 10)).map((day) => ({
    day,
    runs: runs.filter((run) => run.created_at.startsWith(day) && (run.conclusion === "success" || run.conclusion === "failure")).length,
    failedRuns: runs.filter((run) => run.created_at.startsWith(day) && run.conclusion === "failure").length,
    cancelledRuns: runs.filter((run) => run.created_at.startsWith(day) && run.conclusion === "cancelled").length,
    newFlakes: [...first.values()].filter((sighting) => sighting.source === "soak" && sighting.at.startsWith(day)).length,
  }));
}

const cell = (value: string): string => code(value).replaceAll("|", "\\|");

/** The days a test's sightings count toward the list of flaky tests to fix. */
export const FIX_DAYS = 7;
/** The most issue numbers the report names whose fix could not be read. */
const MAX_UNREAD_SHOWN = 20;

/**
 * What the daily report needs from the ledger, as of `now`: the stale claims, the tests to fix (with each one's fix, read
 * from its issue's timeline) and the sightings. Each issue's timeline is read apart: one that cannot be read leaves that
 * issue unknown (no one's claim; its test stays to fix and is named in `unread`), never the report unwritten.
 */
export async function dailyLedger(repo: string, now: number, api: Api = githubApi, warn: (line: string) => void = console.error): Promise<{ stale: Stale[]; fix: ToFix[]; unread: number[]; unreadClaims: number[]; sightings: Sighting[] }> {
  const issues = await ledgerIssues(repo, api);
  const timelines = new Map<number, TimelineEvent[] | null>();
  const timeline = async (number: number): Promise<TimelineEvent[] | null> => {
    if (!timelines.has(number)) {
      try { timelines.set(number, await pages<TimelineEvent>(api, `repos/${repo}/issues/${number}/timeline?per_page=100`)); }
      catch (error) {
        timelines.set(number, null);
        warn(`::warning title=Flake ledger::the timeline of #${number} could not be read: ${workflowData(error instanceof Error ? error.message : String(error))}`);
      }
    }
    return timelines.get(number)!;
  };
  const states: { issue: LedgerIssue; openedAt: string; linked: boolean }[] = [];
  const taken = new Set<number>();
  const unreadClaims: number[] = [];
  for (const issue of issues.filter((candidate) => candidate.state === "open")) {
    const read = await timeline(issue.number);
    if (read === null) unreadClaims.push(issue.number);
    // an issue the workflow left open, or one whose reopening names no one, is no lane's claim: neither taken nor stale
    if (read === null || heldByLane(read) !== true) continue;
    taken.add(issue.number);
    states.push({ issue, ...openedAndLinked(issue, read, repo) });
  }
  // the whole history, which the week's tables filter and the soak's first sightings need
  const sightings = await loadSightings(repo, issues, undefined, api);
  const fixes = new Map<number, string>();
  const unread: number[] = [];
  for (const item of toFix(sightings, issues, now)) {
    if (item.issue === null) continue;
    const read = await timeline(item.issue);
    if (read === null) { unread.push(item.issue); continue; }
    const merged = fixedAt(read, repo);
    if (merged !== null) fixes.set(item.issue, merged);
  }
  return { stale: staleItems(states, now), fix: toFix(sightings, issues, now, fixes, taken), unread, unreadClaims, sightings };
}

export interface ToFix {
  readonly test: string;
  readonly issue: number | null;
  readonly sightings: number;
  readonly inQueue: number;
  readonly owner: string;
  /** a lane took it: its issue is open */
  readonly taken: boolean;
  /** when a pull request that fixes it merged, with no sighting since: fixed, watching; null while it is to fix */
  readonly fixedAt: string | null;
}

/**
 * The flaky tests to fix: those seen 2 or more times in the last FIX_DAYS days, or once in a merge queue run (the costly
 * case: it takes a pull request out of the queue; a record pr-merge's flakes.log folded in is one), most seen first.
 */
export function toFix(sightings: readonly Sighting[], issues: readonly LedgerIssue[], now: number, fixes: ReadonlyMap<number, string> = new Map(), taken: ReadonlySet<number> = new Set(issues.filter((issue) => issue.state === "open").map((issue) => issue.number))): ToFix[] {
  const since = now - FIX_DAYS * 86_400_000;
  const byTest = issueByTest(issues);
  const counts = new Map<string, { sightings: number; inQueue: number }>();
  for (const sighting of sightings) {
    const at = Date.parse(sighting.at);
    if (!(at >= since && at <= now)) continue;
    const seen = counts.get(sighting.test) ?? { sightings: 0, inQueue: 0 };
    seen.sightings += 1;
    // pr-merge's flakes.log and the old tracking issue held merge queue runs only
    if (sighting.event === "merge_group" || sighting.source === "pr-merge-log" || sighting.source === "queue-issue") seen.inQueue += 1;
    counts.set(sighting.test, seen);
  }
  return [...counts].filter(([, seen]) => seen.sightings >= 2 || seen.inQueue > 0).map(([test, seen]) => {
    const issue = byTest.get(test);
    const fixed = issue === undefined ? undefined : fixes.get(issue.number);
    // a sighting after the fix merged says it did not fix the test
    const since = fixed !== undefined && !sightings.some((sighting) => sighting.test === test && Date.parse(sighting.at) > Date.parse(fixed) && Date.parse(sighting.at) <= now) ? fixed : null;
    return { test, issue: issue?.number ?? null, ...seen, owner: issue?.labels.map((label) => label.name).find((name) => name.startsWith("lane:")) ?? "-", taken: issue !== undefined && taken.has(issue.number), fixedAt: since };
  }).sort((a, b) => b.sightings - a.sightings || b.inQueue - a.inQueue || a.test.localeCompare(b.test));
}

/** The daily report, its rows cut until it fits MAX_REPORT characters, with what was left out counted. */
export function reportBody(stale: readonly Stale[], groups: ReturnType<typeof weekGroups>, repo: string, days: number, until: string, soak: readonly SoakDay[] = [], fix: readonly ToFix[] = [], unread: readonly number[] = [], unreadClaims: readonly number[] = []): string {
  const open = fix.filter((item) => item.fixedAt === null);
  const watched = fix.filter((item) => item.fixedAt !== null);
  const link = (issue: number | null): string => issue === null ? "-" : `[#${issue}](https://github.com/${repo}/issues/${issue})`;
  const numbers = (list: readonly number[]): string => `${list.slice(0, MAX_UNREAD_SHOWN).map((number) => `#${number}`).join(", ")}${list.length > MAX_UNREAD_SHOWN ? ` and ${list.length - MAX_UNREAD_SHOWN} more` : ""}`;
  const render = (rows: number): string => {
    const table = (list: readonly Grouped[], head: string, other: string): string[] => list.length === 0 ? ["None."] : [
      `| ${head} | Sightings | Infra-suspect | ${other} |`, "|---|---:|---:|---|",
      ...list.slice(0, rows).map((row) => `| ${cell(row.key)} | ${row.sightings} | ${row.infraSuspect} | ${row.others.slice(0, 8).map(cell).join(", ")}${row.others.length > 8 ? ` and ${row.others.length - 8} more` : ""} |`),
      ...(list.length > rows ? ["", `${list.length - rows} more rows; \`bun scripts/flake-ledger.ts week\` lists them all.`] : []),
    ];
    return [
      "<!-- Written by .github/workflows/ci-flakes.yml (scripts/flake-ledger.ts daily) once a day: edits here are replaced. -->",
      `The flake ledger (issues labelled \`${LEDGER_LABEL}\` that the workflow opened) on ${until}.`,
      "",
      `### Flaky tests to fix: ${open.length}`,
      "",
      `Seen 2 or more times in the last ${FIX_DAYS} days, or once in a merge queue run. A test's issue holds its sightings and stays closed until a lane takes the test: that lane reopens it and links its pull request.`,
      "",
      ...(open.length === 0 ? ["None."] : ["| Issue | Test | Sightings | In merge queue runs | Owner | Taken |", "|---|---|---:|---:|---|---|", ...open.slice(0, rows).map((item) => `| ${link(item.issue)} | ${cell(item.test)} | ${item.sightings} | ${item.inQueue} | ${cell(item.owner)} | ${item.taken ? "yes" : "no"} |`)]),
      ...(open.length > rows ? ["", `${open.length - rows} more; \`bun scripts/flake-ledger.ts week\` lists every sighting.`] : []),
      ...(unread.length > 0 ? ["", `Whether a fix merged could not be read for ${numbers(unread)}: listed here until it can.`] : []),
      "",
      `### Fixed, watching: ${watched.length}`,
      "",
      `A pull request that referred to its issue merged, and no sighting since. A sighting after it puts the test back on the list above while it still qualifies.`,
      "",
      ...(watched.length === 0 ? ["None."] : ["| Issue | Test | Sightings | Fix merged |", "|---|---|---:|---|", ...watched.slice(0, rows).map((item) => `| ${link(item.issue)} | ${cell(item.test)} | ${item.sightings} | ${item.fixedAt} |`)]),
      ...(watched.length > rows ? ["", `${watched.length - rows} more.`] : []),
      "",
      `### Taken flakes older than ${STALE_HOURS} hours with no linked pull request: ${stale.length}`,
      "",
      ...(stale.length === 0 ? ["None."] : ["| Issue | Test | Owner | Open since |", "|---|---|---|---|", ...stale.slice(0, rows).map((item) => `| [#${item.number}](https://github.com/${repo}/issues/${item.number}) | ${cell(item.test)} | ${cell(item.owner)} | ${item.openedAt} |`)]),
      ...(stale.length > rows ? ["", `${stale.length - rows} more; the issues labelled \`${LEDGER_LABEL}\` list them all.`] : []),
      ...(unreadClaims.length > 0 ? ["", `Who holds ${numbers(unreadClaims)} could not be read: a claim among them is not counted here.`] : []),
      "",
      `### The last ${days} days by test`,
      "",
      ...table(groups.byTest, "Test", "Host types"),
      "",
      `### The last ${days} days by host type`,
      "",
      ...table(groups.byHost, "Host type", "Tests"),
      "",
      "### Soak runs of main (.github/workflows/soak.yml)",
      "",
      "| Day (UTC) | Runs | Of them failed | Cancelled | Flaky tests first seen by the soak |",
      "|---|---:|---:|---:|---:|",
      ...soak.map((row) => `| ${row.day} | ${row.runs} | ${row.failedRuns} | ${row.cancelledRuns} | ${row.newFlakes} |`),
    ].join("\n");
  };
  for (const rows of [100, 50, 25, 10, 5]) {
    const body = render(rows);
    if (body.length <= MAX_REPORT) return body;
  }
  return render(0);
}

async function loadSightings(repo: string, issues: readonly LedgerIssue[], since?: string, api: Api = githubApi): Promise<Sighting[]> {
  const all: Sighting[] = [];
  for (const issue of issues) all.push(...sightingsIn(await commentsOf(api, repo, issue.number, since), keyOf(issue.body)));
  // a closed twin may still hold a sighting that was moved to the issue kept: each counts once
  return all.filter((sighting, index) => all.findIndex((other) => sameSighting(other, sighting)) === index);
}

interface SoakJob {
  readonly name: string;
  readonly conclusion: string | null;
  readonly started_at: string | null;
  readonly run_attempt?: number;
}

const isPart = (job: SoakJob): boolean => job.name.startsWith("Soak (");

/**
 * Soak runs of main (dispatched, on main) that ran tests in some attempt, each once, with the outcome of the latest
 * attempt that ran them: failure when one of its soak jobs failed, cancelled when none failed but one was cancelled. An
 * attempt whose soak jobs all were skipped or never started ran nothing, and a run with no other is no run.
 */
export function ranTests(runs: readonly { readonly id: number; readonly created_at: string; readonly run_attempt?: number; readonly conclusion?: string | null; readonly attempts?: ReadonlyMap<number, string | null> }[], jobs: ReadonlyMap<number, readonly SoakJob[]>): { created_at: string; conclusion: string }[] {
  return runs.flatMap((run) => {
    const parts = (jobs.get(run.id) ?? []).filter(isPart);
    const ran = parts.filter((job) => job.started_at !== null && job.conclusion !== "skipped" && job.conclusion !== null);
    if (ran.length === 0) return [];
    // the latest attempt that ran tests, read whole: a part of it cancelled before it started makes it unfinished too
    const last = Math.max(...ran.map((job) => job.run_attempt ?? 1));
    const latest = parts.filter((job) => (job.run_attempt ?? 1) === last);
    const failed = latest.some((job) => job.started_at !== null && job.conclusion !== null && !["success", "cancelled", "skipped"].includes(job.conclusion));
    // parts never started may be missing from the list: the selected attempt's own conclusion says so (the run's, when it is
    // the latest; an earlier one's, read apart, when a later attempt was refused)
    const own = last === (run.run_attempt ?? 1) ? run.conclusion : run.attempts?.get(last);
    const cancelled = latest.some((job) => job.conclusion === "cancelled") || own === "cancelled";
    return [{ created_at: run.created_at, conclusion: failed ? "failure" : cancelled ? "cancelled" : "success" }];
  });
}

const soakRuns = async (repo: string, since: string): Promise<{ created_at: string; conclusion: string }[]> => {
  type SoakRun = { id: number; created_at: string; status: string; run_attempt?: number; conclusion?: string | null; attempts?: Map<number, string | null> };
  let runs: SoakRun[];
  try {
    runs = (JSON.parse(await gh(["api", `repos/${repo}/actions/workflows/soak.yml/runs?per_page=100&branch=main&event=workflow_dispatch&created=>=${since.slice(0, 10)}`, "--paginate", "--slurp"])) as { workflow_runs: SoakRun[] }[]).flatMap((page) => page.workflow_runs);
  } catch (error) {
    // no soak.yml on the default branch yet: no runs; any other failure stays one
    if (/HTTP 404/.test(String(error))) return [];
    throw error;
  }
  const jobs = new Map<number, SoakJob[]>();
  // every attempt's jobs: a later attempt that was refused does not undo an earlier one that ran
  for (const run of runs.filter(({ status }) => status === "completed")) {
    jobs.set(run.id, (JSON.parse(await gh(["api", `repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`, "--paginate", "--slurp"])) as { jobs: SoakJob[] }[]).flatMap((page) => page.jobs));
    // a run attempted again: each earlier attempt's own conclusion, for the one that ran tests
    if ((run.run_attempt ?? 1) > 1) {
      run.attempts = new Map();
      for (let attempt = 1; attempt < run.run_attempt!; attempt++) {
        run.attempts.set(attempt, (JSON.parse(await gh(["api", `repos/${repo}/actions/runs/${run.id}/attempts/${attempt}`])) as { conclusion: string | null }).conclusion);
      }
    }
  }
  return ranTests(runs, jobs);
};

const defaultRepo = async (): Promise<string> => (await gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"])).trim();

async function main(): Promise<void> {
  const [command, argument] = process.argv.slice(2);
  const { values } = parseArgs({
    args: process.argv.slice(argument && !argument.startsWith("--") ? 4 : 3),
    options: { repo: { type: "string" }, run: { type: "string" }, attempt: { type: "string", default: "1" }, days: { type: "string", default: "7" }, close: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false } },
  });
  const repo = values.repo ?? await defaultRepo();
  const dryRun = values["dry-run"];
  const days = Number(values.days);
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const finish = (failures: number): void => { if (failures > 0) { console.error(`${failures} ledger writes failed`); process.exitCode = 1; } };
  switch (command) {
    case "record": {
      if (!values.run || !/^\d+$/.test(values.run) || !/^\d+$/.test(values.attempt)) throw new Error("Usage: bun scripts/flake-ledger.ts record --repo owner/name --run <id> [--attempt <n>] [--dry-run]");
      const { sightings, partial, soak } = await runSightings(repo, values.run, Number(values.attempt));
      console.log(`Run ${values.run}, attempt ${values.attempt}: ${sightings.length} sightings${partial > 0 ? `; ${partial} things were not read whole` : ""}.`);
      // a soak run of main keeps every failing test it found; other runs keep to the cap
      finish(await record(repo, sightings, { dryRun, cap: soak ? null : MAX_TESTS_A_RUN }) + partial);
      return;
    }
    case "week": {
      const groups = weekGroups(await loadSightings(repo, await ledgerIssues(repo), since), since);
      console.log(`Flaky tests seen since ${since}, by test:`);
      for (const row of groups.byTest) console.log(`  ${String(row.sightings).padStart(4)}  ${row.key}  [${row.others.join(", ")}]${row.infraSuspect > 0 ? `  (${row.infraSuspect} infra-suspect)` : ""}`);
      console.log("By host type:");
      for (const row of groups.byHost) console.log(`  ${String(row.sightings).padStart(4)}  ${row.key}  (${row.others.length} tests${row.infraSuspect > 0 ? `, ${row.infraSuspect} infra-suspect` : ""})`);
      return;
    }
    case "soak": {
      // the whole history: a test is the soak's find only when nothing saw it before, however long ago
      const rows = soakDays(await soakRuns(repo, since), await loadSightings(repo, await ledgerIssues(repo)), days, Date.now());
      console.log("Day (UTC)   runs  failed  cancelled  new flakes");
      for (const row of rows) console.log(`${row.day}  ${String(row.runs).padStart(4)}  ${String(row.failedRuns).padStart(6)}  ${String(row.cancelledRuns).padStart(9)}  ${String(row.newFlakes).padStart(10)}`);
      return;
    }
    case "daily": {
      // one moment for the whole report: a sighting that crosses the window's edge mid-job does not move between sections
      const now = Date.now();
      const until = new Date(now).toISOString();
      const from = new Date(now - days * 86_400_000).toISOString();
      const { stale, fix, unread, unreadClaims, sightings } = await dailyLedger(repo, now);
      const body = reportBody(stale, weekGroups(sightings, from, until), repo, days, until, soakDays(await soakRuns(repo, from), sightings, days, now), fix, unread, unreadClaims);
      const open = await pages<{ number: number; title: string; user: { login: string } | null; pull_request?: unknown }>(githubApi, `repos/${repo}/issues?state=open&per_page=100&creator=${encodeURIComponent(BOT)}`);
      const report = open.filter((issue) => issue.pull_request === undefined && issue.title === REPORT_TITLE && issue.user?.login === BOT).map((issue) => issue.number).sort((a, b) => a - b)[0];
      if (dryRun) { console.log(`Would ${report === undefined ? "create" : `replace the body of #${report} with`}:\n${body}`); return; }
      if (report === undefined) await gh(["api", "-X", "POST", `repos/${repo}/issues`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ title: REPORT_TITLE, body }) });
      else await gh(["api", "-X", "PATCH", `repos/${repo}/issues/${report}`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ body }) });
      console.log(`Daily report written${report === undefined ? "" : ` to #${report}`}.`);
      return;
    }
    case "import-log": {
      if (!argument) throw new Error("Usage: bun scripts/flake-ledger.ts import-log <flakes.log | -> --repo owner/name [--dry-run]");
      const text = argument === "-" ? await new Response(Bun.stdin.stream()).text() : readFileSync(argument, "utf8");
      // the repository was renamed from devswha/ovis: its older lines are this repository's own runs
      const sightings = logSightings(text, repo, [repo, "devswha/ovis"]);
      console.log(`${sightings.length} sightings in the log.`);
      finish(await record(repo, sightings, { dryRun, cap: null }));
      return;
    }
    case "import-issue": {
      if (!argument || !/^\d+$/.test(argument)) throw new Error("Usage: bun scripts/flake-ledger.ts import-issue <number> --repo owner/name [--close] [--dry-run]");
      // the one issue this folds in: the merge queue's old tracking issue, which the workflow's token opened; any other
      // number leaves both it and the ledger untouched
      const source = JSON.parse(await gh(["api", `repos/${repo}/issues/${argument}`])) as { title: string; user: { login: string } | null; pull_request?: unknown };
      if (source.title !== LEGACY_TITLE || source.user?.login !== BOT || source.pull_request !== undefined) {
        throw new Error(`#${argument} is not the old tracking issue "${LEGACY_TITLE}" that ${BOT} opened: nothing was written`);
      }
      const { sightings, unresolved, marked } = queueIssueSightings(await pages(githubApi, `repos/${repo}/issues/${argument}/comments?per_page=100`), repo);
      console.log(`#${argument}: ${marked} marked comments of the token or a maintainer, ${sightings.length} sightings, ${unresolved.length} unresolved${unresolved.length > 0 ? `: ${unresolved.join(", ")}` : ""}.`);
      const kept = accepted(sightings, Number.POSITIVE_INFINITY).sightings.length;
      const failures = await record(repo, sightings, { dryRun, cap: null });
      finish(failures + unresolved.length);
      if (values.close && failures === 0 && unresolved.length === 0 && !dryRun) {
        await gh(["api", "-X", "POST", `repos/${repo}/issues/${argument}/comments`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ body: `Folded into the flake ledger: one issue per flaky test, labelled \`${LEDGER_LABEL}\` (scripts/flake-ledger.ts). ${marked} marked comments became ${kept} sightings. New sightings go there.` }) });
        await gh(["api", "-X", "PATCH", `repos/${repo}/issues/${argument}`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ state: "closed", state_reason: "completed" }) });
        console.log(`Closed #${argument}.`);
      }
      return;
    }
    default:
      throw new Error("Usage: bun scripts/flake-ledger.ts record | week | soak | daily | import-log | import-issue (see the comment at the top of scripts/flake-ledger.ts)");
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
