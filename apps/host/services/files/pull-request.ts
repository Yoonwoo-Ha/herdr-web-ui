/**
 * The pull request of a workspace's branch, read and merged through the `gh` this PC already has
 * signed in: nothing new to sign in to, and no token passes through this server. gh runs in the
 * workspace's folder, so it finds the branch's pull request and the repository itself.
 */
import { remember } from "../../platform/remember.ts";
import { homedir } from "node:os";
import { PULL_REQUEST_LOG_CHARS, PULL_REQUEST_LOG_LINES, PULL_REQUEST_MAX_COMMENT_CHARS, PULL_REQUEST_MAX_THREADS,
  type GitHubCliAccount, type GitHubCliStatus, type PullRequestCheck, type PullRequestCheckLog, type PullRequestCheckState, type PullRequestMergeMethod, type PullRequestMergeResult, type PullRequestThread, type PullRequestView } from "../../../../packages/protocol/pull-request.ts";
import { HIDES } from "../../../../packages/protocol/browser-control.ts";
import { fastGitInfo } from "./git-fast.ts";
import { mayBeGitHub, NOT_TRUSTED, remotesOf, saysNotTrusted } from "./git-refusal.ts";

export interface PullRequestOptions {
  gh?: readonly string[];
  /** Agent-facing merge coordinator command. When absent, the installed command is used if present. */
  mergeRequest?: readonly string[];
  deadlineMs?: number;
  prNumber?: number | undefined;
  prRepo?: string | undefined;
  /** Somebody asked for it anew: what was kept is no answer. */
  refresh?: boolean;
}

const PR_REPO_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;

/** True when `value` is a safe `owner/name` or `host/owner/name` GitHub repository slug. */
export function isValidPullRequestRepo(value: string): boolean {
  if (value.length === 0 || value.length > 400 || value.includes("..")) return false;
  const parts = value.split("/");
  if (parts.length === 2) {
    return PR_REPO_SEGMENT.test(parts[0]!) && PR_REPO_SEGMENT.test(parts[1]!);
  }
  if (parts.length === 3) {
    return HOST.test(parts[0]!) && PR_REPO_SEGMENT.test(parts[1]!) && PR_REPO_SEGMENT.test(parts[2]!);
  }
  return false;
}

function repoOwnerAndName(prRepo: string): { owner: string; name: string } | null {
  if (!isValidPullRequestRepo(prRepo)) return null;
  const parts = prRepo.split("/");
  return parts.length === 3
    ? { owner: parts[1]!, name: parts[2]! }
    : { owner: parts[0]!, name: parts[1]! };
}

export class PullRequestError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message);
  }
}

const DEADLINE_MS = 20_000;
/** a pull request's JSON with its checks is a few hundred kilobytes at most */
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const LOG_KEEP_BYTES = 256 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;
const OID = /^[0-9a-f]{40}$/;
const JOB_ID = /^[0-9]{1,20}$/;
const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::[0-9]{1,5})?$/;
const MERGEABLE_STATES = new Set(["clean", "unstable", "has_hooks"]);
const MERGE_QUEUE_QUERY = "query($owner:String!,$name:String!,$base:String!){repository(owner:$owner,name:$name){mergeQueue(branch:$base){id}}}";
const PR_FIELDS = "number,title,url,state,isDraft,headRefName,baseRefName,headRefOid,mergeStateStatus,statusCheckRollup,author";
/** resolved threads are only skipped here: GitHub filters none, so pages are read until enough open ones are found */
const THREAD_PAGES = 10;
const THREADS_QUERY = `query($owner:String!,$name:String!,$number:Int!,$base:String!,$after:String){repository(owner:$owner,name:$name){viewerDefaultMergeMethod mergeQueue(branch:$base){id} pullRequest(number:$number){reviewThreads(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{isResolved isOutdated path line comments(first:1){totalCount nodes{author{login} body url}}}}}}}`;

function ghEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
  return { ...env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_PAGER: "cat", NO_COLOR: "1", CLICOLOR: "0", GIT_TERMINAL_PROMPT: "0" };
}

interface GhRun { code: number; stdout: string; stderr: string }

async function readCapped(stream: ReadableStream<Uint8Array>, maxBytes: number, keepTail: boolean): Promise<{ text: string; overflow: boolean }> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let overflow = false;
  for await (const chunk of stream) {
    chunks.push(chunk);
    bytes += chunk.byteLength;
    while (bytes > maxBytes) {
      overflow = true;
      if (!keepTail) return { text: "", overflow };
      bytes -= chunks.shift()!.byteLength;
    }
  }
  return { text: Buffer.concat(chunks).toString("utf8"), overflow };
}

/** `signInAdvice: "report"` hands back a run whose words advise gh auth login instead of throwing gh_signed_out */
async function runGh(cwd: string, args: string[], options: PullRequestOptions, keepTail = false, signInAdvice: "throw" | "report" = "throw"): Promise<GhRun & { overflow: boolean }> {
  const found = options.gh ?? (() => { const path = Bun.which("gh"); return path === null ? null : [path]; })();
  if (found === null) throw new PullRequestError("gh_missing", "GitHub CLI (gh) is not installed on this PC", 409);
  let proc: ReturnType<typeof Bun.spawn<"ignore", "pipe", "pipe">>;
  try {
    proc = Bun.spawn([...found, ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: ghEnvironment() });
  } catch {
    throw new PullRequestError("gh_missing", "GitHub CLI (gh) is not installed on this PC", 409);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  // the deadline holds the answer, not only gh: a child gh started (git) may keep the pipes open after gh is gone
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { proc.kill(); reject(new PullRequestError("gh_timeout", "gh did not answer in time", 504)); }, options.deadlineMs ?? DEADLINE_MS);
  });
  try {
    const [out, err, code] = await Promise.race([Promise.all([readCapped(proc.stdout, keepTail ? LOG_KEEP_BYTES : MAX_JSON_BYTES, keepTail).then((read) => { if (read.overflow && !keepTail) proc.kill(); return read; }), readCapped(proc.stderr, MAX_STDERR_BYTES, true), proc.exited]), deadline]);
    if (out.overflow && !keepTail) throw new PullRequestError("gh_failed", "gh answered more than this view reads", 502);
    // gh exits 4 when it needs a sign-in; older releases only say so. Its advice for a remote on no
    // GitHub host (a Gitea one) names gh auth login too, though gh is signed in: failure() says that one
    if (signInAdvice === "throw" && (code === 4 || (/gh auth login/.test(err.text) && !NO_GITHUB_REMOTE.test(err.text)))) throw new PullRequestError("gh_signed_out", "gh on this PC is not signed in to GitHub", 409);
    return { code, stdout: out.text, stderr: err.text, overflow: out.overflow };
  } finally {
    clearTimeout(timer);
  }
}

function mergeRequestCommand(options: PullRequestOptions): readonly string[] | null {
  if (options.mergeRequest !== undefined) return options.mergeRequest.length > 0 ? options.mergeRequest : null;
  if (options.gh !== undefined) return null;
  if (process.env.MERGE_REQUEST_COMMAND) return [process.env.MERGE_REQUEST_COMMAND];
  const path = Bun.which("merge-request");
  if (path !== null) return [path];
  // Workspace servers on old-desktop and Mac mini use the same client through home-server
  // when their coordinator host is configured. Tests inject `gh`, which keeps the legacy path.
  if (Bun.which("tailscale") === null || !process.env.MERGE_COORDINATOR_HOST) return null;
  return ["ssh", process.env.MERGE_COORDINATOR_HOST, "merge-request"];
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function runMergeRequest(cwd: string, args: string[], options: PullRequestOptions): Promise<GhRun & { overflow: boolean }> {
  const found = mergeRequestCommand(options);
  if (found === null) throw new PullRequestError("merge_request_missing", "The merge coordinator client is not installed on this PC", 409);
  let proc: ReturnType<typeof Bun.spawn<"ignore", "pipe", "pipe">>;
  const command = found[0] === "ssh" && found.length >= 3
    ? [...found.slice(0, 2), [...found.slice(2), ...args].map(shellQuote).join(" ")]
    : [...found, ...args];
  try {
    proc = Bun.spawn(command, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: ghEnvironment() });
  } catch {
    throw new PullRequestError("merge_request_missing", "The merge coordinator client is not installed on this PC", 409);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { proc.kill(); reject(new PullRequestError("merge_request_timeout", "The merge coordinator did not answer in time", 504)); }, options.deadlineMs ?? 90_000);
  });
  try {
    const [out, err, code] = await Promise.race([Promise.all([
      readCapped(proc.stdout, MAX_JSON_BYTES, false).then((read) => { if (read.overflow) proc.kill(); return read; }),
      readCapped(proc.stderr, MAX_STDERR_BYTES, true), proc.exited,
    ]), deadline]);
    if (out.overflow) throw new PullRequestError("merge_request_failed", "The merge coordinator answered more than this view reads", 502);
    return { code, stdout: out.text, stderr: err.text, overflow: out.overflow };
  } finally {
    clearTimeout(timer);
  }
}

function coordinatorAnswer(run: GhRun): Record<string, unknown> {
  let answer: Record<string, unknown>;
  try {
    answer = parseJson(run.stdout);
  } catch {
    throw new PullRequestError("merge_request_failed", firstLine(run.stderr) || "The merge coordinator returned an unreadable response", run.code === 0 ? 502 : 409);
  }
  if (run.code !== 0 && answer["state"] !== "failed") {
    const message = text(answer["message"]) ?? text(answer["detail"]) ?? firstLine(run.stderr) ?? "The merge coordinator failed";
    throw new PullRequestError("merge_request_failed", message, 409);
  }
  return answer;
}

const SIGNED_IN = /Logged in to (\S+) (?:account|as) ([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\b/;
/** an entry gh could not sign in with: the lines under it, an "Active account" one too, are its own */
const NOT_SIGNED_IN = /\b(?:Failed|Timeout trying) to log in to\b/i;

/**
 * The accounts `gh auth status` says it is signed in to, from its words: gh 2.40 and later write
 * "Logged in to <host> account <login>" with an "Active account: true" line under the one in use, older
 * releases "Logged in to <host> as <login>". A token line is never read, whatever it shows.
 */
export function signedInAccounts(text: string): GitHubCliAccount[] {
  const accounts: GitHubCliAccount[] = [];
  let last: GitHubCliAccount | null = null;
  for (const line of text.split("\n")) {
    const found = SIGNED_IN.exec(line);
    // a host's heading (not indented) or an entry that failed ends the entry before it
    if (/^\S/.test(line) || NOT_SIGNED_IN.test(line)) last = null;
    if (found && HOST.test(found[1]!)) {
      last = { host: found[1]!, login: found[2]!, active: false };
      accounts.push(last);
    } else if (last !== null && /Active account:\s*true/i.test(line)) {
      last.active = true;
    }
  }
  return accounts.slice(0, 20);
}

/** What Settings → GitHub shows for this PC: whether gh is here, and the accounts it is signed in to */
export async function githubCliStatus(options: PullRequestOptions = {}): Promise<GitHubCliStatus> {
  try {
    // gh writes its report on stdout, or on stderr when an account has a problem: both are read. Its advice to run
    // gh auth login for one broken account leaves the healthy ones listed, so it is read here, not thrown
    const run = await runGh(homedir(), ["auth", "status"], options, false, "report");
    return { gh: "found", accounts: signedInAccounts(`${run.stdout}\n${run.stderr}`) };
  } catch (error) {
    if (error instanceof PullRequestError && error.code === "gh_missing") return { gh: "missing" };
    throw error;
  }
}

/** gh's first line of complaint, as one plain line: shown in the view, so no control characters */
function firstLine(stderr: string): string {
  return Bun.stripANSI(stderr.split("\n").find((line) => line.trim() !== "") ?? "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/^X\s+/, "").trim().slice(0, 300);
}

const NO_GITHUB_REMOTE = /none of the git remotes|no git remotes/i;

const noGitHubRemote = () => new PullRequestError("no_github_remote", "No remote of this repository is on a GitHub host gh knows", 409);

function failure(stderr: string, fallback: string): PullRequestError {
  if (/no pull requests found/i.test(stderr)) return new PullRequestError("no_pull_request", "This branch has no pull request", 404);
  if (/not a git repository/i.test(stderr)) return new PullRequestError("not_a_repository", "This folder is not inside a git repository", 409);
  if (saysNotTrusted(stderr)) return new PullRequestError(NOT_TRUSTED.code, NOT_TRUSTED.message, NOT_TRUSTED.status);
  if (NO_GITHUB_REMOTE.test(stderr)) return noGitHubRemote();
  return new PullRequestError("gh_failed", firstLine(stderr) || fallback, 502);
}

/**
 * gh says that it is missing or signed out before it looks at the folder. Where the folder holds nothing gh could show,
 * that is the reason to tell: installing gh or signing in would change nothing.
 */
async function withoutGh(cwd: string, error: unknown): Promise<unknown> {
  if (!(error instanceof PullRequestError) || (error.code !== "gh_missing" && error.code !== "gh_signed_out")) return error;
  const read = await remotesOf(cwd);
  if (read === null) return error;
  if ("urls" in read) return read.urls.some(mayBeGitHub) ? error : noGitHubRemote();
  // a folder that is gone also keeps gh from starting, which reads as a missing gh
  if (/cannot change to/i.test(read.refusal)) return new PullRequestError("invalid_cwd", "This folder cannot be read", 409);
  const refused = failure(read.refusal, "");
  return refused.code === "gh_failed" ? error : refused;
}

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string | null => typeof value === "string" && value !== "" ? value : null;
/** What somebody else wrote may go into an agent's message box: without colour codes, control characters but tab and newline, and what hides or turns around what is read. */
// those of one byte first: taken for the start of a colour code they would have the letters behind them go too
const plain = (written: string): string => Bun.stripANSI(written.replace(/\r\n?/g, "\n").replace(/[\u0080-\u009f]/g, "")).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(HIDES, "");
/** The same of a name, which is one line. */
const named = (value: unknown): string | null => text(plain(text(value) ?? "").replace(/\s+/g, " ").trim());
/** What gh gives as an address, where a browser may be led there. */
export const httpUrl = (value: unknown): string | null => { const url = text(value); return url !== null && /^https?:\/\//.test(url) ? url : null; };

function checkState(item: Record<string, unknown>): PullRequestCheckState {
  if (item["__typename"] === "StatusContext") {
    const state = String(item["state"] ?? "").toUpperCase();
    return state === "SUCCESS" ? "pass" : state === "FAILURE" || state === "ERROR" ? "fail" : "pending";
  }
  if (String(item["status"] ?? "").toUpperCase() !== "COMPLETED") return "pending";
  switch (String(item["conclusion"] ?? "").toUpperCase()) {
    case "SUCCESS": return "pass";
    case "SKIPPED": return "skipped";
    case "NEUTRAL": case "STALE": return "neutral";
    default: return "fail";
  }
}

const CHECK_ORDER: Record<PullRequestCheckState, number> = { fail: 0, pending: 1, pass: 2, neutral: 3, skipped: 3 };

function checksOf(rollup: unknown): PullRequestCheck[] {
  const checks = (Array.isArray(rollup) ? rollup : []).map(record).map((item): PullRequestCheck => {
    const status = item["__typename"] === "StatusContext";
    const url = httpUrl(status ? item["targetUrl"] : item["detailsUrl"]);
    return {
      name: named(status ? item["context"] : item["name"]) ?? "check",
      workflow: status ? null : named(item["workflowName"]),
      state: checkState(item),
      url,
      job_id: status || url === null ? null : url.match(/\/actions\/runs\/\d+\/job\/(\d+)/)?.[1] ?? null,
    };
  });
  return checks.map((check, index) => ({ check, index })).sort((a, b) => CHECK_ORDER[a.check.state] - CHECK_ORDER[b.check.state] || a.index - b.index).map(({ check }) => check);
}

function threadsOf(connection: Record<string, unknown>): PullRequestThread[] {
  const nodes = (Array.isArray(connection["nodes"]) ? connection["nodes"] : []).map(record);
  return nodes.filter((node) => node["isResolved"] !== true).map((node): PullRequestThread => {
    const comments = record(node["comments"]);
    const first = record((Array.isArray(comments["nodes"]) ? comments["nodes"] : [])[0]);
    return {
      path: named(node["path"]) ?? "",
      line: typeof node["line"] === "number" ? node["line"] : null,
      outdated: node["isOutdated"] === true,
      author: named(record(first["author"])["login"]),
      body: plain(text(first["body"]) ?? "").slice(0, PULL_REQUEST_MAX_COMMENT_CHARS),
      comments: typeof comments["totalCount"] === "number" ? comments["totalCount"] : 1,
      url: httpUrl(first["url"]),
    };
  });
}

/** `-f`, not `-F`: gh would send a repository named `2048` or `true` as a number or a boolean */
const repositoryVariables = (owner: string, name: string): string[] => ["-f", `owner=${owner}`, "-f", `name=${name}`];

function placeOf(url: string | null): { host: string; owner: string; name: string } | null {
  const match = url?.match(/^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/\d+/);
  return match ? { host: match[1]!, owner: match[2]!, name: match[3]! } : null;
}

function parseJson(stdout: string): Record<string, unknown> {
  try { return record(JSON.parse(stdout)); } catch { throw new PullRequestError("gh_failed", "gh answered something this view cannot read", 502); }
}

const PR_CACHE_MAX = 64;
export const PR_CACHE_FRESH_TTL_MS = 20_000;
export const PR_CACHE_STALE_TTL_MS = 120_000;
let prFreshTtlMs = PR_CACHE_FRESH_TTL_MS;
let prStaleTtlMs = PR_CACHE_STALE_TTL_MS;

interface CachedPullRequest {
  readonly view: PullRequestView;
  readonly repoKey: string;
  readonly cachedAt: number;
}

const prCache = new Map<string, CachedPullRequest>();
const prInFlight = new Map<string, { readonly repoKey: string; readonly promise: Promise<PullRequestView> }>();
const prRepoGeneration = new Map<string, number>();

export function clearPullRequestCache(): void {
  prCache.clear();
  prInFlight.clear();
  prRepoGeneration.clear();
}

export function setPullRequestCacheTtl(freshMs = PR_CACHE_FRESH_TTL_MS, staleMs = PR_CACHE_STALE_TTL_MS): void {
  prFreshTtlMs = freshMs;
  prStaleTtlMs = staleMs;
}

function pullRequestCacheIdentity(cwd: string, options: PullRequestOptions): { key: string; repoKey: string } {
  const ghKey = options.gh ? options.gh.join("\0") : "";
  const prKey = `${options.prNumber === undefined ? "" : String(options.prNumber)}\0${options.prRepo ?? ""}`;
  const git = fastGitInfo(cwd);
  if (git !== null) {
    const repoKey = git.commonDir;
    return {
      key: `${ghKey}\0${repoKey}\0${git.repository.branch ?? ""}\0${git.repository.head ?? ""}\0${prKey}`,
      repoKey,
    };
  }
  return { key: `${ghKey}\0${cwd}\0${prKey}`, repoKey: cwd };
}

function invalidatePullRequestRepo(repoKey: string): void {
  prRepoGeneration.set(repoKey, (prRepoGeneration.get(repoKey) ?? 0) + 1);
  for (const [key, entry] of prCache) {
    if (entry.repoKey === repoKey) prCache.delete(key);
  }
  for (const [key, entry] of prInFlight) {
    if (entry.repoKey === repoKey) prInFlight.delete(key);
  }
}

async function fetchPullRequestView(cwd: string, options: PullRequestOptions): Promise<PullRequestView> {
  const repoArgs = options.prNumber !== undefined && options.prRepo ? ["-R", options.prRepo] : [];
  const viewArgs = options.prNumber === undefined
    ? ["pr", "view", "--json", PR_FIELDS]
    : ["pr", "view", String(options.prNumber), ...repoArgs, "--json", PR_FIELDS];
  // a pull request named with its repository needs no folder
  const viewed = await runGh(cwd, viewArgs, options).catch(async (error: unknown) => { throw repoArgs.length > 0 ? error : await withoutGh(cwd, error); });
  if (viewed.code !== 0) throw failure(viewed.stderr, "gh could not read this branch's pull request");
  const pr = parseJson(viewed.stdout);
  const url = httpUrl(pr["url"]);
  const number = pr["number"];
  const headOid = text(pr["headRefOid"]);
  const place = placeOf(url);
  if (url === null || typeof number !== "number" || headOid === null || !OID.test(headOid) || place === null) throw new PullRequestError("gh_failed", "gh answered something this view cannot read", 502);
  const { host, owner, name } = place;
  const baseRef = text(pr["baseRefName"]) ?? "";
  const threads: PullRequestThread[] = [];
  let repository: Record<string, unknown> = {};
  let after: string | null = null;
  let more = false;
  for (let page = 0; page < THREAD_PAGES && threads.length <= PULL_REQUEST_MAX_THREADS; page++) {
    const queried = await runGh(cwd, ["api", "graphql", ...(host === "github.com" ? [] : ["--hostname", host]), "-f", `query=${THREADS_QUERY}`, ...repositoryVariables(owner, name), "-F", `number=${number}`, "-f", `base=${baseRef}`, ...(after === null ? [] : ["-f", `after=${after}`])], options);
    if (queried.code !== 0) throw failure(queried.stderr, "gh could not read the review threads");
    repository = record(record(parseJson(queried.stdout)["data"])["repository"]);
    const connection = record(record(repository["pullRequest"])["reviewThreads"]);
    threads.push(...threadsOf(connection));
    const pageInfo = record(connection["pageInfo"]);
    after = text(pageInfo["endCursor"]);
    more = pageInfo["hasNextPage"] === true && after !== null;
    if (!more) break;
  }
  const method = String(repository["viewerDefaultMergeMethod"] ?? "MERGE").toLowerCase();
  const mergeQueue = repository["mergeQueue"] !== null && repository["mergeQueue"] !== undefined;
  const state = String(pr["state"] ?? "").toLowerCase();
  const mergeState = String(pr["mergeStateStatus"] ?? "unknown").toLowerCase();
  const draft = pr["isDraft"] === true;
  return {
    number,
    title: named(pr["title"]) ?? "",
    author: named(record(pr["author"])["login"]),
    url,
    state: state === "merged" ? "merged" : state === "closed" ? "closed" : "open",
    draft,
    head_ref: named(pr["headRefName"]) ?? "",
    base_ref: baseRef,
    head_oid: headOid,
    merge_state: mergeState,
    merge_queue: mergeQueue,
    mergeable: state === "open" && !draft && MERGEABLE_STATES.has(mergeState) && (!mergeQueue || mergeRequestCommand(options) !== null),
    merge_method: method === "squash" || method === "rebase" ? method : "merge",
    checks: checksOf(pr["statusCheckRollup"]),
    threads: threads.slice(0, PULL_REQUEST_MAX_THREADS),
    threads_truncated: more || threads.length > PULL_REQUEST_MAX_THREADS,
  };
}

function startPullRequestFetch(key: string, repoKey: string, cwd: string, options: PullRequestOptions): Promise<PullRequestView> {
  const running = prInFlight.get(key);
  if (running !== undefined) return running.promise;
  const gen = prRepoGeneration.get(repoKey) ?? 0;
  const entry = {
    repoKey,
    promise: fetchPullRequestView(cwd, options).then((view) => {
      if ((prRepoGeneration.get(repoKey) ?? 0) === gen && (prFreshTtlMs > 0 || prStaleTtlMs > 0)) {
        remember(prCache, key, { view, repoKey, cachedAt: Date.now() }, PR_CACHE_MAX);
      }
      return view;
    }).finally(() => {
      if (prInFlight.get(key) === entry) prInFlight.delete(key);
    }),
  };
  prInFlight.set(key, entry);
  return entry.promise;
}

/** GET /api/workspace/pr: the pull request of the branch checked out in `cwd`. */
export async function pullRequestView(cwd: string, options: PullRequestOptions = {}): Promise<PullRequestView> {
  const { key, repoKey } = pullRequestCacheIdentity(cwd, options);
  const now = Date.now();
  const cached = options.refresh === true ? undefined : prCache.get(key);
  if (cached !== undefined) {
    const age = now - cached.cachedAt;
    if (age < prFreshTtlMs) {
      remember(prCache, key, cached, PR_CACHE_MAX);
      return cached.view;
    }
    if (age < prStaleTtlMs) {
      remember(prCache, key, cached, PR_CACHE_MAX);
      // Stale-while-revalidate: answer immediately and refresh once in the background.
      if (!prInFlight.has(key)) {
        void startPullRequestFetch(key, repoKey, cwd, options).catch(() => {});
      }
      return cached.view;
    }
    prCache.delete(key);
  }
  return startPullRequestFetch(key, repoKey, cwd, options);
}

/** GitHub's log line prefix: an ISO time, then a space */
const TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/;

/** GET /api/workspace/pr/log: the last lines of an Actions job's log, from the workspace's repository. */
export async function pullRequestLog(cwd: string, jobId: string, host: string, options: PullRequestOptions = {}): Promise<PullRequestCheckLog> {
  if (!JOB_ID.test(jobId)) throw new PullRequestError("invalid_job", "job_id must be an Actions job's number", 400);
  if (!HOST.test(host)) throw new PullRequestError("invalid_host", "host must be the pull request's GitHub host", 400);
  const explicitRepo = options.prRepo ? repoOwnerAndName(options.prRepo) : null;
  if (options.prRepo && explicitRepo === null) throw new PullRequestError("invalid_pr_repo", "pr_repo must be owner/name or host/owner/name", 400);
  const repoPath = explicitRepo ? `${explicitRepo.owner}/${explicitRepo.name}` : "{owner}/{repo}";
  // gh api goes to github.com unless told: an Enterprise repository's path and the github.com token must not
  const run = await runGh(cwd, ["api", ...(host === "github.com" ? [] : ["--hostname", host]), `repos/${repoPath}/actions/jobs/${jobId}/logs`], options, true);
  if (run.code !== 0) throw failure(run.stderr, "gh could not read that job's log");
  const lines = run.stdout.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n").map((line) => plain(line.replace(TIMESTAMP, "")));
  if (run.overflow) lines.shift();
  while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
  let kept = lines.slice(-PULL_REQUEST_LOG_LINES);
  while (kept.length > 1 && kept.join("\n").length > PULL_REQUEST_LOG_CHARS) kept = kept.slice(1);
  const joined = kept.join("\n");
  return { job_id: jobId, text: joined.slice(-PULL_REQUEST_LOG_CHARS), truncated: run.overflow || kept.length < lines.length || joined.length > PULL_REQUEST_LOG_CHARS };
}

export interface MergeInput { number: number; head_oid: string; base_ref: string; method: PullRequestMergeMethod; repo?: string | undefined }

/** The body of POST /api/workspace/pr/merge, past its folder fields; null when it is not one. */
export function mergeInputOf(body: Record<string, unknown>): MergeInput | null {
  const { number, head_oid: headOid, base_ref: baseRef, method, repo } = body;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) return null;
  if (typeof headOid !== "string" || !OID.test(headOid)) return null;
  if (typeof baseRef !== "string" || baseRef === "" || baseRef.length > 255) return null;
  if (method !== "merge" && method !== "squash" && method !== "rebase") return null;
  if (repo !== undefined && (typeof repo !== "string" || !isValidPullRequestRepo(repo))) return null;
  return { number, head_oid: headOid, base_ref: baseRef, method, ...(repo === undefined ? {} : { repo }) };
}

/**
 * POST /api/workspace/pr/merge: GitHub merges the pull request only while its head is still the
 * commit the view showed (`--match-head-commit`); its base, which gh cannot pin, is read again just
 * before, so a pull request moved to another base is not merged into it. The branch stays: the
 * workspace has it checked out.
 */
export async function mergePullRequest(cwd: string, input: MergeInput, options: PullRequestOptions = {}): Promise<PullRequestMergeResult> {
  const repoSlug = input.repo ?? options.prRepo;
  // The UI supplies an explicit repository. In that case the coordinator can perform the
  // validation read itself, so this PC does not need a GitHub write-capable gh login at all.
  if (repoSlug && input.method === "squash" && mergeRequestCommand(options) !== null) {
    const coordinator = await runMergeRequest(cwd, ["enqueue", String(input.number), "-R", repoSlug, "--head", input.head_oid, "--base", input.base_ref], options);
    const answer = coordinatorAnswer(coordinator);
    const state = typeof answer["state"] === "string" ? answer["state"] : "";
    if (state === "merged") {
      invalidatePullRequestRepo(pullRequestCacheIdentity(cwd, options).repoKey);
      return { state: "merged", ...(typeof answer["operation_id"] === "string" ? { operation_id: answer["operation_id"] } : {}), ...(typeof answer["merge_commit"] === "string" ? { merge_commit: answer["merge_commit"] } : {}) };
    }
    if (state === "enqueued") return { state: "enqueued", ...(typeof answer["operation_id"] === "string" ? { operation_id: answer["operation_id"] } : {}) };
    const detail = text(answer["message"]) ?? text(answer["detail"]) ?? firstLine(coordinator.stderr) ?? "The merge coordinator refused the pull request";
    throw new PullRequestError("merge_refused", detail, 409);
  }
  const repoArgs = repoSlug ? ["-R", repoSlug] : [];
  const viewed = await runGh(cwd, ["pr", "view", String(input.number), ...repoArgs, "--json", "baseRefName,headRefOid,url"], options);
  if (viewed.code !== 0) throw failure(viewed.stderr, "gh could not read the pull request");
  const now = parseJson(viewed.stdout);
  if (now["baseRefName"] !== input.base_ref || now["headRefOid"] !== input.head_oid) throw new PullRequestError("pull_request_changed", "The pull request changed since it was shown; refresh it before merging", 409);
  // through a merge queue gh only queues it, and the queue merges whatever the head is by then
  const place = placeOf(httpUrl(now["url"]));
  if (place === null) throw new PullRequestError("gh_failed", "gh answered something this view cannot read", 502);
  // Prefer the durable coordinator when it is installed. It owns the GitHub write token and the
  // merge queue, so the PC hosting this workspace never needs a local merge lock or Dori state.
  if (place.host === "github.com" && input.method === "squash" && mergeRequestCommand(options) !== null) {
    const coordinator = await runMergeRequest(cwd, ["enqueue", String(input.number), "-R", `${place.owner}/${place.name}`, "--head", input.head_oid], options);
    const answer = coordinatorAnswer(coordinator);
    const state = typeof answer["state"] === "string" ? answer["state"] : "";
    if (state === "merged") {
      invalidatePullRequestRepo(pullRequestCacheIdentity(cwd, options).repoKey);
      return { state: "merged", ...(typeof answer["operation_id"] === "string" ? { operation_id: answer["operation_id"] } : {}), ...(typeof answer["merge_commit"] === "string" ? { merge_commit: answer["merge_commit"] } : {}) };
    }
    if (state === "enqueued") {
      return { state: "enqueued", ...(typeof answer["operation_id"] === "string" ? { operation_id: answer["operation_id"] } : {}) };
    }
    const detail = text(answer["message"]) ?? text(answer["detail"]) ?? firstLine(coordinator.stderr) ?? "The merge coordinator refused the pull request";
    throw new PullRequestError("merge_refused", detail, 409);
  }
  const queued = await runGh(cwd, ["api", "graphql", ...(place.host === "github.com" ? [] : ["--hostname", place.host]), "-f", `query=${MERGE_QUEUE_QUERY}`, ...repositoryVariables(place.owner, place.name), "-f", `base=${input.base_ref}`], options);
  if (queued.code !== 0) throw failure(queued.stderr, "gh could not read the base branch's merge rules");
  if (record(record(parseJson(queued.stdout)["data"])["repository"])["mergeQueue"] != null) throw new PullRequestError("merge_queue", "This base branch merges through a merge queue; merge it on GitHub", 409);
  const run = await runGh(cwd, ["pr", "merge", String(input.number), ...repoArgs, `--${input.method}`, "--match-head-commit", input.head_oid], options);
  if (run.code !== 0) throw new PullRequestError("merge_refused", firstLine(run.stderr) || "GitHub did not merge the pull request", 409);
  invalidatePullRequestRepo(pullRequestCacheIdentity(cwd, options).repoKey);
  return { state: "merged" };
}

/** GET /api/workspace/pr/merge: recover a queued coordinator operation after the caller exits. */
export async function mergeRequestStatus(cwd: string, operationId: string, options: PullRequestOptions = {}): Promise<PullRequestMergeResult & { detail?: string }> {
  if (!/^mr-[0-9]+-[1-9][0-9]{0,9}-[0-9a-f]{12}-[0-9]+$/.test(operationId)) {
    throw new PullRequestError("invalid_operation", "operation_id is invalid", 400);
  }
  const run = await runMergeRequest(cwd, ["status", operationId], options);
  const answer = coordinatorAnswer(run);
  const state = typeof answer["state"] === "string" ? answer["state"] : "";
  if (!["enqueued", "merged", "closed", "superseded", "failed"].includes(state)) {
    throw new PullRequestError("merge_request_failed", "The merge coordinator returned an unknown operation state", 502);
  }
  return {
    state: state as PullRequestMergeResult["state"],
    ...(typeof answer["operation_id"] === "string" ? { operation_id: answer["operation_id"] } : { operation_id: operationId }),
    ...(typeof answer["merge_commit"] === "string" ? { merge_commit: answer["merge_commit"] } : {}),
    ...(typeof answer["detail"] === "string" ? { detail: answer["detail"] } : {}),
  };
}
