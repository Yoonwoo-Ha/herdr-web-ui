import { filePath } from "./resource-requests.ts";
import type { GitHubCliStatus, GitHubSignInRequest, GitHubSignInStarted, GitResolveResponse, PullRequestCheckLog, PullRequestMergeRequest, PullRequestView, PullRequestsOverviewResponse, WorkspaceCloneRequest, WorkspaceCloneResponse } from "../protocol/pull-request.ts";
import type { EditableText, TextSaved, TextSaveRequest } from "../protocol/files.ts";
import { machinePath } from "../protocol/machines.ts";
import type { DirectoryCreated, DirectoryListing, FileInfo, RepoBranchComparison, RepoDiffFileList, RepoDiffFilePatch, RepoDiffRefs, RepoDiffScope, ProjectFavicon } from "../protocol/protocol.ts";
import type { HostHttp } from "./host-http.ts";

export interface RepoDiffQuery {
  paneId: string | null;
  directory: string | null;
  scope: RepoDiffScope;
  base: string | null;
  head: string | null;
  comparison: RepoBranchComparison | null;
}

export interface PullRequestTarget { paneId: string | null; directory: string | null; prNumber?: number | undefined; prRepo?: string | undefined }

export function createFilesRequests(http: HostHttp) {
  const { getJson, postJson, sendJson, apiFetch, errorFrom } = http;

  async function fetchDirectories(path: string, hidden: boolean, machineId = "local", files = false, paneId: string | null = null): Promise<DirectoryListing> {
    const query = new URLSearchParams({ path, ...(hidden ? { hidden: "1" } : {}), ...(files ? { files: "1" } : {}), ...(paneId ? { pane_id: paneId } : {}) });
    return getJson<DirectoryListing>(machinePath(machineId, `workspace/directories?${query.toString()}`));
  }

  async function createDirectory(path: string, name: string, machineId = "local"): Promise<DirectoryCreated> {
    return postJson(machinePath(machineId, "workspace/directories"), { path, name });
  }

  async function fetchFileInfo(path: string, paneId: string | null, machineId = "local"): Promise<FileInfo | { candidates: string[] }> {
    const url = filePath(machineId, "stat", path, paneId);
    const response = await apiFetch(url);
    if (response.status === 409) {
      const body = (await response.json().catch(() => null)) as { error?: { candidates?: unknown } } | null;
      if (Array.isArray(body?.error?.candidates)) return { candidates: body.error.candidates.map(String) };
    }
    if (!response.ok) throw await errorFrom(url, response);
    return (await response.json()) as FileInfo;
  }

  async function fetchEditableText(path: string, paneId: string, machineId = "local"): Promise<EditableText> {
    return getJson<EditableText>(filePath(machineId, "text", path, paneId), { cache: "no-store" });
  }

  async function saveEditableText(request: TextSaveRequest, machineId = "local"): Promise<TextSaved> {
    return (await (await sendJson(machinePath(machineId, "fs/text"), "PUT", request)).json()) as TextSaved;
  }

  async function fetchProjectFavicon(root: string, machineId = "local"): Promise<FileInfo | null> {
    return (await getJson<ProjectFavicon>(projectFaviconUrl(root, machineId))).icon;
  }

  function projectFaviconUrl(root: string, machineId = "local"): string {
    return machinePath(machineId, `fs/favicon?${new URLSearchParams({ root }).toString()}`);
  }

  function fileUrl(path: string, paneId: string | null, machineId = "local", download = false): string {
    return filePath(machineId, "file", path, paneId, download);
  }

  function repoDiffQuery(query: RepoDiffQuery): URLSearchParams {
    const pinned = query.scope === "branch" && query.comparison !== null;
    return new URLSearchParams({
      ...(query.paneId ? { pane_id: query.paneId } : {}),
      ...(query.directory ? { directory: query.directory } : {}),
      scope: query.scope,
      ...((query.scope === "commit" || query.scope === "branch") && !pinned && query.base ? { base: query.base } : {}),
      ...(query.scope === "commit" && query.head ? { head: query.head } : {}),
      ...(pinned ? { comparison: JSON.stringify(query.comparison) } : {}),
    });
  }

  async function fetchRepoDiffRefs(query: Pick<RepoDiffQuery, "paneId" | "directory">, machineId = "local"): Promise<RepoDiffRefs> {
    const params = new URLSearchParams({ ...(query.paneId ? { pane_id: query.paneId } : {}), ...(query.directory ? { directory: query.directory } : {}) });
    return getJson<RepoDiffRefs>(machinePath(machineId, `workspace/diff/refs?${params.toString()}`));
  }

  async function fetchRepoDiffFiles(query: RepoDiffQuery, machineId = "local"): Promise<RepoDiffFileList> {
    return getJson<RepoDiffFileList>(machinePath(machineId, `workspace/diff/files?${repoDiffQuery(query).toString()}`));
  }

  async function fetchRepoDiffFile(query: RepoDiffQuery, path: string, oldPath: string | null, machineId = "local"): Promise<RepoDiffFilePatch> {
    const params = repoDiffQuery(query);
    params.set("path", path);
    if (oldPath !== null) params.set("old_path", oldPath);
    return getJson<RepoDiffFilePatch>(machinePath(machineId, `workspace/diff/file?${params.toString()}`));
  }

  function pullRequestParams(target: PullRequestTarget): URLSearchParams {
    return new URLSearchParams({ ...(target.paneId ? { pane_id: target.paneId } : {}), ...(target.directory ? { directory: target.directory } : {}) });
  }

  async function fetchPullRequest(target: PullRequestTarget, machineId = "local"): Promise<PullRequestView> {
    const params = pullRequestParams(target);
    if (target.prNumber !== undefined) params.set("pr_number", String(target.prNumber));
    if (target.prRepo) params.set("pr_repo", target.prRepo);
    return getJson<PullRequestView>(machinePath(machineId, `workspace/pr?${params.toString()}`));
  }

  async function fetchPullRequestLog(target: PullRequestTarget, jobId: string, host: string, machineId = "local"): Promise<PullRequestCheckLog> {
    const params = pullRequestParams(target);
    params.set("job_id", jobId);
    params.set("host", host);
    if (target.prRepo) params.set("pr_repo", target.prRepo);
    return getJson<PullRequestCheckLog>(machinePath(machineId, `workspace/pr/log?${params.toString()}`));
  }

  /** POST /api/workspace/pr/merge: merges the pull request at the head it was read at, with the method shown. */
  async function mergePullRequest(target: PullRequestTarget, merge: Pick<PullRequestMergeRequest, "number" | "head_oid" | "base_ref" | "method">, machineId = "local"): Promise<void> {
    await sendJson(machinePath(machineId, "workspace/pr/merge"), "POST", { ...(target.paneId ? { pane_id: target.paneId } : {}), ...(target.directory ? { directory: target.directory } : {}), ...(target.prRepo ? { repo: target.prRepo } : {}), ...merge } satisfies PullRequestMergeRequest);
  }

  async function resolveGitTarget(input: string, machineId = "local", signal?: AbortSignal): Promise<GitResolveResponse> {
    return postJson(machinePath(machineId, "workspace/git-resolve"), { input }, signal);
  }

  async function cloneRepository(request: WorkspaceCloneRequest, machineId = "local", signal?: AbortSignal): Promise<WorkspaceCloneResponse> {
    return postJson(machinePath(machineId, "workspace/clone"), request, signal);
  }

  async function fetchPullRequestsOverview(refresh = false, machineId = "local", signal?: AbortSignal): Promise<PullRequestsOverviewResponse> {
    const query = refresh ? "?refresh=1" : "";
    return getJson<PullRequestsOverviewResponse>(machinePath(machineId, `workspace/prs${query}`), signal ? { signal } : undefined);
  }

  /** Settings → GitHub: the PC's gh and the accounts it is signed in to */
  async function fetchGitHubStatus(machineId = "local", signal?: AbortSignal): Promise<GitHubCliStatus> {
    return getJson<GitHubCliStatus>(machinePath(machineId, "workspace/github/status"), signal ? { signal } : undefined);
  }

  /** opens a tab on the PC that runs `gh auth login` (packages/protocol/pull-request.ts GITHUB_SIGN_IN_COMMAND) */
  async function startGitHubSignIn(request: GitHubSignInRequest, machineId = "local"): Promise<GitHubSignInStarted> {
    return postJson(machinePath(machineId, "workspace/github/sign-in"), request);
  }

  return {
    fetchDirectories, createDirectory, fetchFileInfo, fetchEditableText, saveEditableText, fetchProjectFavicon,
    projectFaviconUrl, fileUrl, fetchRepoDiffRefs, fetchRepoDiffFiles, fetchRepoDiffFile, fetchPullRequest,
    fetchPullRequestLog, mergePullRequest, resolveGitTarget, cloneRepository, fetchPullRequestsOverview,
    fetchGitHubStatus, startGitHubSignIn,
  };
}
