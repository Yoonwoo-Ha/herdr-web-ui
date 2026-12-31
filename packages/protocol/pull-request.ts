/**
 * The pull request of a workspace's branch, as the PC that runs the workspace reads it through its
 * own `gh` sign-in (GET /api/workspace/pr, /api/workspace/pr/log; GET/POST /api/workspace/pr/merge).
 */

/** How a check stands: `fail` covers failed, timed out, cancelled and action required. */
export type PullRequestCheckState = "pass" | "fail" | "pending" | "skipped" | "neutral";

export interface PullRequestCheck {
  name: string;
  /** the Actions workflow a check run belongs to; null for a commit status or another app's check */
  workflow: string | null;
  state: PullRequestCheckState;
  /** the check's page on GitHub, when it has one */
  url: string | null;
  /** an Actions job's id, whose log GET /api/workspace/pr/log reads; null for any other check */
  job_id: string | null;
}

/** An unresolved review thread: where it is and its first comment. */
export interface PullRequestThread {
  path: string;
  /** the line in the pull request's current diff; null when the thread is outdated or on the file */
  line: number | null;
  outdated: boolean;
  author: string | null;
  /** the first comment's text, cut at PULL_REQUEST_MAX_COMMENT_CHARS */
  body: string;
  /** how many comments the thread holds, the first included */
  comments: number;
  url: string | null;
}

/** GitHub's merge methods; a merge uses the repository's default for the signed-in user. */
export type PullRequestMergeMethod = "merge" | "squash" | "rebase";

/** Result of the agent-facing merge coordinator. `enqueued` means GitHub will finish it later. */
export interface PullRequestMergeResult {
  state: "waiting" | "submitting" | "unknown" | "enqueued" | "merged" | "closed" | "superseded" | "blocked" | "removed" | "failed";
  /** Status polling has ended without a confirmed outcome. Check GitHub before retrying. */
  needs_verification?: boolean;
  operation_id?: string;
  merge_commit?: string;
  detail?: string;
}

/** GET /api/workspace/pr */
export interface PullRequestView {
  number: number;
  title: string;
  /** who opened it; an older server does not say */
  author?: string | null;
  url: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  head_ref: string;
  base_ref: string;
  /** the head commit the view was read at: a merge names it, so a push after the read is not merged */
  head_oid: string;
  /** GitHub's mergeStateStatus, lower case: clean, unstable, has_hooks, blocked, behind, dirty, draft, unknown */
  merge_state: string;
  /** the base branch uses a merge queue, which a configured coordinator can enter */
  merge_queue: boolean;
  /** an open, ready pull request GitHub would merge now: required checks and reviews passed, no conflict */
  mergeable: boolean;
  merge_method: PullRequestMergeMethod;
  /** failing first, then pending, then the rest, each in GitHub's order */
  checks: PullRequestCheck[];
  threads: PullRequestThread[];
  /** more unresolved threads than the view lists */
  threads_truncated: boolean;
}

/** GET /api/workspace/pr/log: the tail of an Actions job's log, timestamps and colour codes removed. */
export interface PullRequestCheckLog {
  job_id: string;
  text: string;
  /** earlier lines were left out */
  truncated: boolean;
}

/** POST /api/workspace/pr/merge */
export interface PullRequestMergeRequest {
  pane_id?: string;
  directory?: string;
  number: number;
  head_oid: string;
  /** the base the view showed: a pull request moved to another base since is refused, not merged there */
  base_ref: string;
  method: PullRequestMergeMethod;
  /** Explicitly retry a stopped coordinator request for this same head. */
  retry?: boolean;
  /** explicit owner/name (or host/owner/name) repository when merging a numbered PR from a non-default remote */
  repo?: string;
}

export const PULL_REQUEST_MAX_THREADS = 100;
export const PULL_REQUEST_MAX_COMMENT_CHARS = 2_000;
export const PULL_REQUEST_LOG_LINES = 80;
export const PULL_REQUEST_LOG_CHARS = 8_000;

export type GitTargetHost = "github" | "gitlab" | "generic";

export interface GitResolvedExisting {
  workspace_id: string;
  label: string;
  cwd: string;
}

/** POST /api/workspace/git-resolve: inspects a repo, issue, or PR URL via this PC's own git/gh/glab. */
export interface GitResolveResponse {
  kind: "repo" | "pr" | "issue";
  host: GitTargetHost;
  host_name: string;
  repo: string;
  repo_name: string;
  clone_url: string;
  ssh_url: string | null;
  suggested_dir: string;
  existing: GitResolvedExisting | null;
  number?: number;
  title?: string;
  url?: string;
  branch?: string;
  base_branch?: string;
  fetch_ref?: string;
  checks_summary?: string | null;
  checks_state?: "pass" | "fail" | "pending" | "none";
  open_threads?: number;
  author?: string | null;
  draft_prompt?: string;
  cli_warning?: { code: string; message: string } | null;
}

/** POST /api/workspace/clone */
export interface WorkspaceCloneRequest {
  clone_url: string;
  ssh_url?: string | null;
  target_dir: string;
}

export interface WorkspaceCloneResponse {
  path: string;
  cloned_via: "ssh" | "https";
  already_existed?: boolean;
}

/** GET /api/workspace/prs: open pull requests across repositories currently open in workspaces on this PC. A watching device is refused, as for /api/workspace/pr. */
export interface PullRequestOverviewItem {
  repo: string;
  repo_name: string;
  host: "github" | "gitlab";
  number: number;
  title: string;
  url: string;
  head_ref: string;
  base_ref: string;
  /** PR lifecycle state on the forge; absent defaults to "open" for older servers. */
  state?: "open" | "merged" | "closed";
  draft: boolean;
  author: string | null;
  checks_state: "pass" | "fail" | "pending" | "none";
  checks_label: string;
  review_decision: string | null;
  workspace_id: string | null;
  /** additional workspaces whose active agent session referenced this PR (optional for older servers) */
  linked_workspace_ids?: string[];
  pane_id: string | null;
  repo_workspace_id: string | null;
}

export interface PullRequestsOverviewResponse {
  items: PullRequestOverviewItem[];
  repos_checked: number;
  cli_warning: { code: string; message: string } | null;
}

/** One account `gh auth status` lists on the PC: never its token */
export interface GitHubCliAccount {
  host: string;
  login: string;
  /** the account gh uses for this host; an older gh that does not say is read as false */
  active: boolean;
}

/**
 * GET /api/workspace/github/status: whether the PC has the GitHub CLI (gh), and which accounts it is
 * signed in to. An empty `accounts` means gh is there but signed in to none (or only with a broken token).
 */
export type GitHubCliStatus = { gh: "missing" } | { gh: "found"; accounts: GitHubCliAccount[] };

/**
 * POST /api/workspace/github/sign-in: a new tab on the PC runs `gh auth login` in its shell, in the workspace
 * `workspace_id` names, or in a new workspace without one. The answer names the new pane to open.
 */
export interface GitHubSignInRequest { workspace_id?: string | null }
export interface GitHubSignInStarted { pane_id: string; workspace_id: string }

/** what the sign-in tab types into its shell: the browser flow, HTTPS for git, on github.com */
export const GITHUB_SIGN_IN_COMMAND = "gh auth login --hostname github.com --git-protocol https --web";
