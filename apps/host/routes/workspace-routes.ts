/**
 * The workspace routes: a folder's listing and a new folder, a repository's changes, and the
 * workspaces, tabs and worktrees herdr makes, renames, moves and closes. They answer from herdr
 * and the disk; the dispatcher in index.ts runs the access gate first.
 */
import type { ServerContext } from "./dispatch.ts";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { fromSdkCaller } from "../../../packages/protocol/delegation.ts";
import { MAX_LABEL_CHARS } from "../../../packages/protocol/labels.ts";
import { MAX_INVENTORY_WORKSPACES, type WorktreeInventoryEntry } from "../../../packages/protocol/workspace-lifecycle.ts";
import { hasNoControlCharacters, firstMessageFault } from "../../../packages/protocol/launch-rules.ts";
import type { DirectoryCreated, TabMoved, TabMovedToWorkspace, WorkspaceMoved } from "../../../packages/protocol/protocol.ts";
import { FirstMessageInterrupted, type AgentLaunch } from "../core/index.ts";
import type { MoveReceipt } from "../platform/order-sequence.ts";
import { agentFault, type AgentPayload } from "../panes/agent-launch.ts";
import { chosenDirectory, createDirectory, expandedDirectory, listDirectories } from "../services/files/directories.ts";
import { scopeToPolicy, type FileSafetyScope } from "../services/files/file-view.ts";
import { FileSafetyError } from "../services/files/fs-safety.ts";
import { HerdrError, paneClose, sessionSnapshot, tabCreate, tabMove, tabRename, workspaceCreate, workspaceMove, workspaceRename, wholeSnapshot, worktreeCreate, worktreeList, worktreeOpen, worktreeRemove } from "../herdr/client.ts";
import { badRequest, conflictResponse, isJsonObject, jsonResponse, readJsonObject, setRequestRoute } from "../platform/http.ts";
import { errorResponse, wordedHeaders } from "../herdr/worded-errors.ts";
import { paneContext } from "../agents/common/pane-context.ts";
import { GitStartError, cloneRepository, fetchRefInRepo, listOpenPullRequests, resolveGitTarget, type OpenWorkspaceContext } from "../services/files/git-start.ts";
import { readWorkspaceSessionPrRefs, type SessionConversationReader } from "../services/files/session-prs.ts";
import { PullRequestError, githubCliStatus, isValidPullRequestRepo, mergeInputOf, mergePullRequest, mergeRequestStatus, pullRequestLog, pullRequestView } from "../services/files/pull-request.ts";
import { GITHUB_SIGN_IN_COMMAND, type GitHubSignInStarted } from "../../../packages/protocol/pull-request.ts";
import { inputController, ovisWriter } from "../terminal/input-ledger.ts";
import { repoDiffResponse } from "../services/files/repo-diff.ts";
import { repoLogResponse } from "../services/files/repo-log.ts";
import { leavesNobody } from "../../../next/server/worktrees.ts";

/**
 * herdr deletes a worktree though somebody in another workspace is in it, as an agent that was moved there; the screens
 * refuse that by the same function. Of all there are: Collie, whom sessionSnapshot leaves out, may be in it as well.
 */
async function refuseWhileInUse(workspaceId: string): Promise<void> {
  const { workspaces, panes } = await wholeSnapshot();
  const checkout = workspaces.find(({ workspace_id }) => workspace_id === workspaceId)?.worktree?.checkout_path;
  // one that is no worktree herdr refuses in its own words
  if (!checkout) return;
  await leavesNobody(workspaceId, checkout, {
    workspaces: workspaces.map(({ workspace_id: id, label: name, worktree }) => ({ id, name, folder: worktree?.checkout_path, panes: panes.flatMap((pane) => pane.workspace_id === id ? [pane.pane_id] : []) })),
    panes: panes.map((pane) => ({ id: pane.pane_id, folder: pane.foreground_cwd || pane.cwd || "", shellIn: pane.cwd ?? undefined, given: pane.label || null, titled: pane.title || pane.terminal_title || null, agent: pane.agent ? { name: pane.display_agent || pane.agent } : null })),
  }).catch((error: Error) => { throw new HerdrError("worktree_in_use", error.message, true); });
}

async function routeFolder(paneId: string | null, directory: string): Promise<string | Response> {
  if (!paneId && directory === "") return badRequest("missing_directory", "pane_id or directory query parameter is required");
  let base: string | undefined;
  if (paneId) {
    try { base = (await paneContext(paneId)).cwd; } catch (error) {
      if (directory === "") return errorResponse(error);
    }
  }
  let cwd = base;
  if (directory !== "") {
    const relative = directory !== "~" && !directory.startsWith("~/") && !isAbsolute(directory);
    if (relative && base === undefined) return badRequest("invalid_cwd", "a relative directory needs the pane it belongs to");
    cwd = expandedDirectory(relative ? resolve(base!, directory) : directory, [base === undefined ? null : resolve(base)]) ?? undefined;
  }
  return cwd ?? badRequest("invalid_cwd", "directory must be a directory this user can read");
}

export const MAX_ENV_VARS = 64;
export const MAX_ENV_BYTES = 32 * 1024;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/**
 * How long one inventory read keeps asking herdr: a workspace still unread then is answered as a timed-out
 * read, so a stalled herdr (10 s per call) cannot hold the answer past the request's 60 s idle limit.
 */
export const INVENTORY_BUDGET_MS = 30_000;
const INVENTORY_CONCURRENCY = 6;

/**
 * What is wrong with a create request's `env`, in the API's words; null when herdr can set it (or there
 * is none). Values are text without control characters, a tab or line break included; the answer
 * never repeats a value, which may be a key.
 */
function envFault(env: unknown): string | null {
  if (env === undefined) return null;
  if (!isJsonObject(env)) return "env must be an object of names to string values";
  const entries = Object.entries(env);
  if (entries.length > MAX_ENV_VARS) return `env may set at most ${MAX_ENV_VARS} variables`;
  let bytes = 0;
  for (const [name, value] of entries) {
    // the name is quoted and cut: before this check it may hold anything
    if (!ENV_NAME.test(name)) return `env name ${JSON.stringify(name.slice(0, 64))} must be letters, digits and _, not starting with a digit`;
    if (typeof value !== "string" || !hasNoControlCharacters(value)) return `env.${name} must be a string without control characters`;
    bytes += Buffer.byteLength(name) + Buffer.byteLength(value);
  }
  if (bytes > MAX_ENV_BYTES) return `env may hold at most ${MAX_ENV_BYTES} bytes`;
  return null;
}

async function readOpenWorkspaces(readConversation?: SessionConversationReader): Promise<OpenWorkspaceContext[]> {
  try {
    const snap = await sessionSnapshot();
    const sessionPrs = readConversation ? await readWorkspaceSessionPrRefs(snap, readConversation).catch(() => null) : null;
    return snap.workspaces.map((ws) => {
      const pane = snap.panes.find((p) => p.workspace_id === ws.workspace_id) ?? null;
      const cwd = ws.worktree?.checkout_path ?? pane?.cwd ?? "";
      const linked = sessionPrs?.get(ws.workspace_id);
      return {
        workspace_id: ws.workspace_id,
        label: ws.label,
        cwd,
        pane_id: pane?.pane_id ?? null,
        is_linked_worktree: ws.worktree?.is_linked_worktree === true,
        ...(linked && linked.length > 0 ? { session_prs: linked } : {}),
      };
    }).filter((ws) => ws.cwd !== "" || (ws.session_prs?.length ?? 0) > 0);
  } catch {
    return [];
  }
}

export async function handleWorkspaceRequest(request: Request, url: URL, pathname: string, bunServer: Pick<ServerContext, "timeout">,
  { sessions, agents, broadcastAll, queueFirstMessage, askFirstMessage }: Pick<ServerContext["services"]["core"], "sessions" | "agents" | "broadcastAll" | "queueFirstMessage" | "askFirstMessage">,
  workspaceMoved: () => MoveReceipt,
  /** false: the folders are another machine's, which hc checks as it starts the shell there */
  localFolders = true,
  scope: FileSafetyScope = {}): Promise<Response | null> {
  const asAsked = (agent: AgentLaunch | undefined) => agent && fromSdkCaller(request.headers) ? agents.asSaved(agent) : agent;
  if (pathname === "/api/workspace/directories" && request.method === "POST") {
    setRequestRoute(pathname);
    let payload: unknown;
    try { payload = await request.json(); } catch { return badRequest("invalid_json", "request body must be JSON"); }
    if (!isJsonObject(payload) || typeof payload["path"] !== "string" || typeof payload["name"] !== "string") return badRequest("invalid_body", "path and name must be strings");
    let made;
    try { made = createDirectory(payload["path"], payload["name"], scopeToPolicy(scope)); } catch (error) {
      if (error instanceof FileSafetyError) return jsonResponse({ error: { code: error.code, message: error.message } }, error.status, { "cache-control": "no-store" });
      return errorResponse(error);
    }
    if ("path" in made) return jsonResponse({ path: made.path } satisfies DirectoryCreated, 201);
    if (made.error === "folder_exists") return conflictResponse("folder_exists", "a file or folder with that name is already there");
    if (made.error === "permission_denied") return jsonResponse({ error: { code: "permission_denied", message: "this user cannot make a folder there" } }, 403);
    return made.error === "invalid_cwd"
      ? badRequest("invalid_cwd", "path must be a directory this user can read")
      : badRequest("invalid_name", "name must be one folder name: not empty, `.` or `..`, without a slash, at most 255 bytes");
  }

  if (pathname === "/api/workspace/directories") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET or POST");
    const paneId = url.searchParams.get("pane_id");
    let base: string | undefined;
    if (paneId) {
      try { base = (await paneContext(paneId)).cwd; } catch {}
      // a relative path whose pane is gone has no folder to be read from: not the server's own
      const path = (url.searchParams.get("path") ?? "").trim();
      if (base === undefined && path !== "" && path !== "~" && !path.startsWith("~/") && !isAbsolute(path)) return badRequest("invalid_cwd", "the pane a relative path belongs to is gone");
    }
    let listing;
    try {
      listing = listDirectories(url.searchParams.get("path") ?? "", url.searchParams.get("hidden") === "1", url.searchParams.get("files") === "1", base, scopeToPolicy(scope));
    } catch (error) {
      if (error instanceof FileSafetyError) return jsonResponse({ error: { code: error.code, message: error.message } }, error.status, { "cache-control": "no-store" });
      return errorResponse(error);
    }
    return listing === null ? badRequest("invalid_cwd", "path must be a directory this user can read") : jsonResponse(listing);
  }

  if (pathname === "/api/workspace/diff/files" || pathname === "/api/workspace/diff/file" || pathname === "/api/workspace/diff/refs") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    // file contents, like /api/fs/file: this app reads them, another site's page does not
    if (request.headers.get("sec-fetch-site") === "cross-site") return jsonResponse({ error: { code: "cross_site", message: "A repository's changes are read from this app" } }, 403);
    const cwd = await routeFolder(url.searchParams.get("pane_id"), (url.searchParams.get("directory") ?? "").trim());
    if (cwd instanceof Response) return cwd;
    return repoDiffResponse(pathname.endsWith("/files") ? "files" : pathname.endsWith("/refs") ? "refs" : "file", cwd, url.searchParams);
  }

  if (pathname === "/api/workspace/git/log" || pathname === "/api/workspace/git/branches" || pathname === "/api/workspace/git/show") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    // commit messages and branch names are the repository's contents, read like its changes
    if (request.headers.get("sec-fetch-site") === "cross-site") return jsonResponse({ error: { code: "cross_site", message: "A repository's history is read from this app" } }, 403);
    const cwd = await routeFolder(url.searchParams.get("pane_id"), (url.searchParams.get("directory") ?? "").trim());
    if (cwd instanceof Response) return cwd;
    return repoLogResponse(pathname.endsWith("/log") ? "log" : pathname.endsWith("/branches") ? "branches" : "show", cwd, url.searchParams);
  }

  // Git / Issue / PR target resolution, repository cloning, and open PR overview across workspaces (#585)
  if (pathname === "/api/workspace/git-resolve") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    if (request.headers.get("sec-fetch-site") === "cross-site") return jsonResponse({ error: { code: "cross_site", message: "Git targets are resolved from this app" } }, 403);
    const payload = await readJsonObject<{ input?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.input !== "string" || payload.input.trim() === "") return badRequest("invalid_git_target", "input is required");
    try {
      const openWorkspaces = await readOpenWorkspaces();
      const resolved = await resolveGitTarget(payload.input, openWorkspaces);
      return jsonResponse(resolved, 200, { "cache-control": "private, no-store" });
    } catch (error) {
      if (error instanceof GitStartError) return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
      return errorResponse(error);
    }
  }

  if (pathname === "/api/workspace/clone") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    if (request.headers.get("sec-fetch-site") === "cross-site") return jsonResponse({ error: { code: "cross_site", message: "Cloning runs from this app" } }, 403);
    const payload = await readJsonObject<{ clone_url?: unknown; ssh_url?: unknown; target_dir?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.clone_url !== "string" || typeof payload.target_dir !== "string") {
      return badRequest("invalid_body", "clone_url and target_dir must be strings");
    }
    bunServer.timeout(request, 165);
    try {
      const cloned = await cloneRepository({
        clone_url: payload.clone_url,
        ...(typeof payload.ssh_url === "string" ? { ssh_url: payload.ssh_url } : {}),
        target_dir: payload.target_dir,
      });
      return jsonResponse(cloned, 200, { "cache-control": "private, no-store" });
    } catch (error) {
      if (error instanceof GitStartError) return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
      return errorResponse(error);
    }
  }

  if (pathname === "/api/workspace/prs") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    if (request.headers.get("sec-fetch-site") === "cross-site") return jsonResponse({ error: { code: "cross_site", message: "Pull requests are read from this app" } }, 403);
    try {
      const openWorkspaces = await readOpenWorkspaces((paneId) => agents.conversation(paneId, {}));
      const overview = await listOpenPullRequests(openWorkspaces, url.searchParams.get("refresh") === "1");
      return jsonResponse(overview, 200, { "cache-control": "private, no-store" });
    } catch (error) {
      return errorResponse(error);
    }
  }

  // The branch's pull request, through this PC's own gh sign-in: read like the changes, merged only on a POST
  if (pathname === "/api/workspace/pr" || pathname === "/api/workspace/pr/log" || pathname === "/api/workspace/pr/merge") {
    setRequestRoute(pathname);
    const mergeRoute = pathname.endsWith("/merge");
    const merging = mergeRoute && request.method === "POST";
    const mergeStatus = mergeRoute && request.method === "GET";
    if (!mergeRoute && request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    if (mergeRoute && !merging && !mergeStatus) return badRequest("method_not_allowed", "use POST");
    // review comments and job logs are the repository's contents: this app reads them, another site's page does not
    if (request.headers.get("sec-fetch-site") === "cross-site") return jsonResponse({ error: { code: "cross_site", message: "A pull request is read from this app" } }, 403);
    let paneId = url.searchParams.get("pane_id");
    let directory = (url.searchParams.get("directory") ?? "").trim();
    let merge = null;
    if (mergeStatus) {
      bunServer.timeout(request, 100);
      const operationId = url.searchParams.get("operation_id") ?? "";
      if (operationId === "") return badRequest("invalid_operation", "operation_id is invalid");
      paneId = url.searchParams.get("pane_id");
      directory = (url.searchParams.get("directory") ?? "").trim();
      const cwd = paneId || directory ? await routeFolder(paneId, directory) : homedir();
      if (cwd instanceof Response) return cwd;
      try {
        return jsonResponse(await mergeRequestStatus(cwd, operationId), 200, { "cache-control": "private, no-store" });
      } catch (error) {
        if (error instanceof PullRequestError) return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
        return errorResponse(error);
      }
    }
    if (merging) {
      bunServer.timeout(request, 100);
      const payload = await readJsonObject<Record<string, unknown>>(request);
      if (payload instanceof Response) return payload;
      merge = mergeInputOf(payload);
      if (merge === null) return badRequest("invalid_body", "number, head_oid (a full commit hash) and method (merge, squash or rebase) are required");
      paneId = typeof payload["pane_id"] === "string" ? payload["pane_id"] : null;
      directory = typeof payload["directory"] === "string" ? payload["directory"].trim() : "";
    }
    const cwd = await routeFolder(paneId, directory);
    if (cwd instanceof Response) return cwd;
    try {
      if (merge !== null) {
        return jsonResponse(await mergePullRequest(cwd, merge), 200, { "cache-control": "private, no-store" });
      }
      let prNumber: number | undefined;
      let prRepo: string | undefined;
      const rawPrRepo = url.searchParams.get("pr_repo");
      if (rawPrRepo !== null && rawPrRepo !== "") {
        if (!isValidPullRequestRepo(rawPrRepo)) return badRequest("invalid_pr_repo", "pr_repo must be owner/name or host/owner/name");
        prRepo = rawPrRepo;
      }
      if (!pathname.endsWith("/log")) {
        const rawPrNumber = url.searchParams.get("pr_number");
        if (rawPrNumber !== null && rawPrNumber !== "") {
          if (!/^[1-9][0-9]{0,9}$/.test(rawPrNumber)) return badRequest("invalid_pr_number", "pr_number must be a positive integer");
          prNumber = Number.parseInt(rawPrNumber, 10);
        }
      }
      const prOptions = {
        ...(prNumber === undefined ? {} : { prNumber }),
        ...(prRepo === undefined ? {} : { prRepo }),
      };
      const body = pathname.endsWith("/log")
        ? await pullRequestLog(cwd, url.searchParams.get("job_id") ?? "", url.searchParams.get("host") ?? "github.com", prOptions)
        : await pullRequestView(cwd, { ...prOptions, refresh: url.searchParams.get("refresh") === "1" });
      return jsonResponse(body, 200, { "cache-control": "private, no-store" });
    } catch (error) {
      if (error instanceof PullRequestError) return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
      return errorResponse(error);
    }
  }

  // Settings → GitHub: whether this PC has gh and which accounts it is signed in to, never a token
  if (pathname === "/api/workspace/github/status") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    if (request.headers.get("sec-fetch-site") === "cross-site") return jsonResponse({ error: { code: "cross_site", message: "GitHub's sign-in is read from this app" } }, 403);
    // gh checks each token with GitHub, which can outlast Bun's default idle timeout; gh itself stops at 20 s
    bunServer.timeout(request, 30);
    try {
      return jsonResponse(await githubCliStatus(), 200, { "cache-control": "private, no-store" });
    } catch (error) {
      if (error instanceof PullRequestError) return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
      return errorResponse(error);
    }
  }

  // A sign-in is gh's own, in a terminal tab the person answers: this server holds no GitHub token (terminal first)
  if (pathname === "/api/workspace/github/sign-in") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    if (request.headers.get("sec-fetch-site") === "cross-site") return jsonResponse({ error: { code: "cross_site", message: "A GitHub sign-in starts from this app" } }, 403);
    const payload = await readJsonObject<{ workspace_id?: unknown }>(request);
    if (payload instanceof Response) return payload;
    const workspaceId = payload.workspace_id ?? null;
    if (workspaceId !== null && (typeof workspaceId !== "string" || workspaceId.trim() === "")) return badRequest("invalid_workspace_id", "workspace_id must be a workspace's id");
    // gh's check (up to 20 s) and then herdr's new tab
    bunServer.timeout(request, 45);
    try {
      const status = await githubCliStatus();
      if (status.gh === "missing") return conflictResponse("gh_missing", "GitHub CLI (gh) is not installed on this PC");
      // a shell tab with no agent and no first message, made as Usage's sign-in tabs are (services/usage/usage-login.ts)
      const options = { cwd: homedir(), label: "GitHub sign-in" };
      const created = workspaceId === null ? await workspaceCreate(options) : await tabCreate({ ...options, workspaceId });
      const paneId = created.root_pane.pane_id;
      broadcastAll({ type: "session-changed" });
      try {
        if (process.platform === "win32") {
          await inputController.sendText(ovisWriter("agent"), paneId, GITHUB_SIGN_IN_COMMAND);
          await inputController.sendKeys(ovisWriter("agent"), paneId, ["Enter"]);
        } else {
          await inputController.sendText(ovisWriter("agent"), paneId, `${GITHUB_SIGN_IN_COMMAND}\r`);
        }
      } catch (error) {
        // a tab the command never reached is no sign-in: it goes, so a retry does not leave one more behind
        await paneClose(paneId).catch((closeError: unknown) => console.warn("Could not close a GitHub sign-in tab whose command was not typed", closeError));
        throw error;
      }
      return jsonResponse({ pane_id: paneId, workspace_id: created.tab.workspace_id } satisfies GitHubSignInStarted);
    } catch (error) {
      if (error instanceof PullRequestError) return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
      return errorResponse(error);
    }
  }

  if (pathname === "/api/workspace/create" || pathname === "/api/tab/create") {
    setRequestRoute(pathname);
    const inWorkspace = pathname === "/api/tab/create";
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<{ workspace_id?: unknown; cwd?: unknown; label?: unknown; agent?: { kind?: unknown; name?: unknown; args?: unknown } | null; first_message?: unknown; first_message_connection?: unknown; env?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (inWorkspace && (typeof payload.workspace_id !== "string" || payload.workspace_id.trim() === "")) {
      return badRequest("missing_workspace_id", "workspace_id is required");
    }
    if (payload.cwd === null) delete payload.cwd;
    if (payload.label === null) delete payload.label;
    if (payload.agent === null) delete payload.agent;
    if (payload.first_message === null) delete payload.first_message;
    if (payload.env === null) delete payload.env;
    const envProblem = envFault(payload.env);
    if (envProblem !== null) return badRequest("invalid_env", envProblem);
    if (payload.cwd !== undefined && typeof payload.cwd !== "string") return badRequest("invalid_cwd", "cwd must be an existing directory");
    // the folder of a create request is one the user picked and sees: a share too
    const folder = payload.cwd === undefined ? undefined : localFolders ? chosenDirectory(payload.cwd) : { path: payload.cwd };
    if (folder !== undefined && "error" in folder) {
      return folder.error === "invalid_cwd" ? badRequest("invalid_cwd", "cwd must be an existing directory")
        : badRequest("permission_denied", `cwd cannot be opened (${folder.reason})`);
    }
    const cwd = folder?.path;
    if (payload.label !== undefined && typeof payload.label !== "string") return badRequest("missing_label", "label must be a string");
    if (typeof payload.label === "string") {
      // a blank name is no name: herdr names the workspace after its folder, the tab by its number
      const label = payload.label.trim();
      if (label.length > MAX_LABEL_CHARS) return badRequest("label_too_long", `label must be at most ${MAX_LABEL_CHARS} characters`);
      if (label === "") delete payload.label;
      else payload.label = label;
    }
    const fault = agentFault(payload.agent);
    if (fault !== null) return badRequest("invalid_agent", fault);
    const messageFault = firstMessageFault(payload.first_message, payload.agent);
    if (messageFault !== null) return badRequest("invalid_first_message", messageFault);
    // the page connection that asked: the only one that may type the message on its own (apps/host/core/pending.ts)
    const requester = payload.first_message_connection ?? null;
    if (requester !== null && (typeof requester !== "string" || requester.length === 0 || requester.length > 128)) {
      return badRequest("invalid_first_message", "first_message_connection must be the id of this page's connection");
    }
    const agent = asAsked(payload.agent as AgentLaunch | undefined);
    // agent.start can legitimately take a minute; Bun's default idle timeout is shorter.
    if (payload.agent) bunServer.timeout(request, 75);
    try {
      const result = await agents.open({
        ...(inWorkspace ? { workspaceId: payload.workspace_id as string } : {}),
        ...(cwd === undefined || cwd === null ? {} : { cwd }),
        ...(typeof payload.label === "string" ? { label: payload.label } : {}),
        ...(payload.env === undefined ? {} : { env: payload.env as Record<string, string> }),
      }, agent, typeof payload.first_message !== "string" ? undefined : {
        text: payload.first_message, requester, ask: askFirstMessage, queue: queueFirstMessage,
      });
      // Let the page select the new pane immediately, without waiting for the collector's debounce.
      broadcastAll({ type: "session-changed" });
      return payload.agent ? jsonResponse(result, 200, wordedHeaders()) : jsonResponse(result);
    } catch (error) {
      if (error instanceof FirstMessageInterrupted) {
        return jsonResponse({ error: { code: error.code, message: error.message }, first_message: error.receipt }, 409, wordedHeaders());
      }
      return errorResponse(error);
    }
  }

  // A worktree is a git checkout herdr opens as a workspace grouped with its repository's.
  // The workspace names the repository; herdr finds the checkout root from its folder.
  if (pathname === "/api/worktree/list") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const workspaceId = url.searchParams.get("workspace_id") ?? "";
    if (workspaceId === "") return badRequest("missing_workspace_id", "workspace_id is required");
    try {
      const listing = await worktreeList(workspaceId);
      return jsonResponse({ source: listing.source, worktrees: listing.worktrees });
    } catch (error) {
      return errorResponse(error);
    }
  }

  // The sidebar's branch labels: every repository and unmarked git workspace of this PC in one request
  // instead of one each (#2661). Workspaces run with bounded concurrency and reuse any listing already
  // returned for another workspace of the same repository.
  if (pathname === "/api/worktree/inventory") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const asked = url.searchParams.getAll("workspace_id");
    if (asked.length === 0 || asked.includes("")) return badRequest("missing_workspace_id", "workspace_id is required");
    const workspaceIds = [...new Set(asked)];
    if (workspaceIds.length > MAX_INVENTORY_WORKSPACES) return badRequest("too_many_workspaces", `at most ${MAX_INVENTORY_WORKSPACES} workspaces per read`);
    const entries = new Array<WorktreeInventoryEntry>(workspaceIds.length);
    const byWorkspace = new Map<string, Extract<WorktreeInventoryEntry, { listing: unknown }>["listing"]>();
    const deadline = Date.now() + INVENTORY_BUDGET_MS;
    let nextIndex = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = nextIndex++;
        if (index >= workspaceIds.length) return;
        const workspaceId = workspaceIds[index]!;
        const known = byWorkspace.get(workspaceId);
        if (known !== undefined) {
          entries[index] = { workspace_id: workspaceId, listing: known };
          continue;
        }
        if (request.signal.aborted || Date.now() >= deadline) {
          entries[index] = { workspace_id: workspaceId, error: { status: 502, code: "timeout", message: "not read: the inventory ran out of time" } };
          continue;
        }
        try {
          const listing = await worktreeList(workspaceId);
          const payload = { source: listing.source, worktrees: listing.worktrees };
          entries[index] = { workspace_id: workspaceId, listing: payload };
          for (const worktree of listing.worktrees) {
            if (!worktree.open_workspace_id || byWorkspace.has(worktree.open_workspace_id)) continue;
            byWorkspace.set(worktree.open_workspace_id, {
              source: { ...listing.source, source_checkout_path: worktree.path },
              worktrees: listing.worktrees,
            });
          }
        } catch (error) {
          const refused = errorResponse(error);
          const body = (await refused.json()) as { error: { code: string; message: string } };
          entries[index] = { workspace_id: workspaceId, error: { status: refused.status, code: body.error.code, message: body.error.message } };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(INVENTORY_CONCURRENCY, workspaceIds.length) }, () => worker()));
    return jsonResponse({ entries }, 200, wordedHeaders());
  }

  if (pathname === "/api/worktree/remove") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<{ workspace_id?: unknown; force?: unknown; expected_checkout?: unknown; expected_git_id?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.workspace_id !== "string" || payload.workspace_id.length === 0) {
      return badRequest("missing_workspace_id", "workspace_id is required");
    }
    if (payload.force !== undefined && typeof payload.force !== "boolean") return badRequest("invalid_force", "force must be a boolean");
    // git can take a while to delete a large checkout; Bun's default idle timeout is shorter.
    bunServer.timeout(request, 75);
    try {
      const { expected_checkout, expected_git_id } = payload;
      // the checkout the confirmation showed: a core refuses the delete when the workspace names another by now
      if (expected_checkout !== undefined && (typeof expected_checkout !== "string" || !isAbsolute(expected_checkout))) {
        return badRequest("invalid_expected_checkout", "expected_checkout must be an absolute path");
      }
      if (expected_git_id !== undefined && (typeof expected_git_id !== "string" || !expected_git_id)) {
        return badRequest("invalid_expected_git_id", "expected_git_id must be a non-empty string");
      }
      const confirmed = { ...(expected_checkout === undefined ? {} : { expected_checkout }), ...(expected_git_id === undefined ? {} : { expected_git_id }) };
      await sessions.mayEnd({ workspaceId: payload.workspace_id, group: false });
      await refuseWhileInUse(payload.workspace_id);
      const removed = await worktreeRemove(payload.workspace_id, payload.force === true, undefined, Object.keys(confirmed).length === 0 ? undefined : confirmed);
      broadcastAll({ type: "session-changed" });
      return jsonResponse({ ok: true, path: removed.path, forced: removed.forced });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (pathname === "/api/worktree/create" || pathname === "/api/worktree/open") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<{ workspace_id?: unknown; branch?: unknown; base?: unknown; label?: unknown; path?: unknown; agent?: AgentPayload | null; fetch_ref?: unknown; first_message?: unknown; first_message_connection?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.workspace_id !== "string" || payload.workspace_id.length === 0) {
      return badRequest("missing_workspace_id", "workspace_id is required");
    }
    const text = (value: unknown, name: string): string | undefined => {
      if (value === undefined || value === null) return undefined;
      if (typeof value !== "string") throw badRequest(`invalid_${name}`, `${name} must be a string`);
      const trimmed = value.trim();
      return trimmed === "" ? undefined : trimmed;
    };
    let branch: string | undefined, base: string | undefined, label: string | undefined, fetchRef: string | undefined;
    try {
      branch = text(payload.branch, "branch"); base = text(payload.base, "base"); label = text(payload.label, "label"); fetchRef = text(payload.fetch_ref, "fetch_ref");
    } catch (response) {
      return response as Response;
    }
    if (label !== undefined && label.length > MAX_LABEL_CHARS) return badRequest("label_too_long", `label must be at most ${MAX_LABEL_CHARS} characters`);
    let path: string | undefined;
    if (payload.path !== undefined && payload.path !== null) {
      if (typeof payload.path !== "string") return badRequest("invalid_path", "path must be a string");
      if (payload.path !== "") path = payload.path;
    }
    if (path !== undefined && !isAbsolute(path)) return badRequest("invalid_path", "path must be absolute");
    const creating = pathname === "/api/worktree/create";
    const agent = creating ? payload.agent ?? undefined : undefined;
    const fault = agentFault(agent);
    if (fault !== null) return badRequest("invalid_agent", fault);
    const rawFirstMessage = payload.first_message === null ? undefined : payload.first_message;
    const messageFault = firstMessageFault(rawFirstMessage, agent);
    if (messageFault !== null) return badRequest("invalid_first_message", messageFault);
    const requester = payload.first_message_connection ?? null;
    if (requester !== null && (typeof requester !== "string" || requester.length === 0 || requester.length > 128)) {
      return badRequest("invalid_first_message", "first_message_connection must be the id of this page's connection");
    }
    if (creating && branch === undefined) return badRequest("missing_branch", "branch is required");
    if (!creating && branch === undefined && path === undefined) return badRequest("missing_target", "path or branch is required");
    // a checkout of a large repository can take a while; Bun's default idle timeout is shorter.
    // and agent.start after it can take a minute more.
    if (creating) bunServer.timeout(request, agent ? 150 : 75);
    const askedFirst = creating && agent && typeof rawFirstMessage === "string" ? askFirstMessage(requester) : null;
    try {
      if (creating && fetchRef !== undefined) {
        const openWs = await readOpenWorkspaces();
        const sourceWs = openWs.find((w) => w.workspace_id === payload.workspace_id);
        if (sourceWs?.cwd) {
          await fetchRefInRepo(sourceWs.cwd, fetchRef);
          if (base === undefined) base = "FETCH_HEAD";
        }
      }
      const current = sessions.captureLifetime();
      const asked = payload.workspace_id;
      const from = (workspaceId: string) => creating
        ? worktreeCreate({ workspaceId, branch: branch as string, base, label, path }, undefined, current)
        : worktreeOpen({ workspaceId, path, branch, label }, undefined, current);
      // herdr starts a worktree only from the workspace on the repository's main checkout. Asked
      // from a workspace on another checkout (herdr does not mark one it did not open as a
      // worktree, so the row offers the action), the call goes to that workspace when it is open.
      const opened = await from(asked).catch(async (error: unknown) => {
        if (!(error instanceof HerdrError) || error.code !== "linked_worktree_source") throw error;
        const parent = await worktreeList(asked).then((listing) => listing.source.source_workspace_id, () => null);
        if (!parent || parent === asked) throw error;
        return from(parent);
      });
      const disconnected = () => {
        if (!creating) throw new HerdrError("connect_failed", "herdr changed while opening the worktree");
        const { path, branch } = opened.worktree;
        return jsonResponse({
          error: { code: "worktree_created", message: `The checkout was created at ${path}. Open the existing worktree after reconnecting.` },
          path, branch,
        }, 409, wordedHeaders());
      };
      if (!current()) return disconnected();
      askedFirst?.at(opened.root_pane.pane_id);
      let pid: number | null = null;
      const starting = asAsked(agent as AgentLaunch | undefined);
      const launched = starting ? await agents.launch(opened.root_pane.pane_id, starting, (value) => { pid = value; }, undefined, current) : {};
      if (!current()) return disconnected();
      let firstMessageReceipt: { id: string; held?: string } | { error: { code: string; message: string } } | null | undefined;
      if (askedFirst && typeof rawFirstMessage === "string" && agent) {
        if ("agent_started" in launched && launched.agent_started) {
          try {
            const queued = await queueFirstMessage(opened.root_pane.pane_id, rawFirstMessage, (agent as AgentLaunch).kind, askedFirst, pid, current);
            firstMessageReceipt = { id: queued.id, ...(queued.state === "held" && queued.error ? { held: queued.error.code } : {}) };
          } catch (err) {
            firstMessageReceipt = { error: { code: "first_message_not_queued", message: err instanceof Error ? err.message : String(err) } };
          }
        } else {
          firstMessageReceipt = null;
        }
      }
      broadcastAll({ type: "session-changed" });
      return jsonResponse({
        workspace_id: opened.workspace.workspace_id,
        pane_id: opened.root_pane.pane_id,
        already_open: opened.already_open === true,
        path: opened.worktree.path,
        branch: opened.worktree.branch,
        ...launched,
        ...(firstMessageReceipt !== undefined ? { first_message: firstMessageReceipt } : {}),
      }, 200, wordedHeaders());
    } catch (error) {
      if (error instanceof GitStartError) return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
      // git's own words for a branch that has no commit yet (a folder just `git init`ed): with no
      // base named there is nothing to check out from, which the dialog says in its own words
      if (creating && base === undefined && error instanceof HerdrError && error.code === "worktree_create_failed" && /invalid reference: HEAD\b/u.test(error.message)) {
        return conflictResponse("repository_without_commits", "the repository has no commits yet");
      }
      return errorResponse(error);
    } finally {
      askedFirst?.end();
    }
  }

  if (pathname === "/api/workspace/rename" || pathname === "/api/workspace/move" || pathname === "/api/workspace/close") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<{ workspace_id?: unknown; label?: unknown; insert_index?: unknown; close_group?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.workspace_id !== "string" || payload.workspace_id.length === 0) {
      return badRequest("missing_workspace_id", "workspace_id is required");
    }
    if (pathname === "/api/workspace/close" && payload.close_group !== undefined && typeof payload.close_group !== "boolean") {
      return badRequest("invalid_close_group", "close_group must be a boolean");
    }
    if (pathname === "/api/workspace/rename") {
      // herdr would keep an empty label, and the sidebar row would show no name
      const label = typeof payload.label === "string" ? payload.label.trim() : "";
      if (label === "") return badRequest("missing_label", "label is required");
      if (label.length > MAX_LABEL_CHARS) return badRequest("label_too_long", `label must be at most ${MAX_LABEL_CHARS} characters`);
      payload.label = label;
    }
    if (pathname === "/api/workspace/move" && (typeof payload.insert_index !== "number" || !Number.isInteger(payload.insert_index) || payload.insert_index < 0)) {
      return badRequest("invalid_index", "insert_index must be a non-negative integer");
    }
    try {
      if (pathname === "/api/workspace/rename") await workspaceRename(payload.workspace_id, payload.label as string);
      else if (pathname === "/api/workspace/move") {
        await workspaceMove(payload.workspace_id, payload.insert_index as number);
        return jsonResponse({ ok: true, ...workspaceMoved() } satisfies WorkspaceMoved);
      } else await sessions.close({ workspaceId: payload.workspace_id, group: payload.close_group === true, changed: () => broadcastAll({ type: "session-changed" }) });
      return jsonResponse({ ok: true });
    } catch (error) {
      return errorResponse(error);
    }
  }

  // herdr moves tabs only within their workspace: a one-pane tab goes as its pane, into a new tab there
  if (pathname === "/api/tab/move-to-workspace") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<{ tab_id?: unknown; workspace_id?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.tab_id !== "string" || payload.tab_id.length === 0) return badRequest("missing_tab_id", "tab_id is required");
    if (typeof payload.workspace_id !== "string" || payload.workspace_id.length === 0) return badRequest("missing_workspace_id", "workspace_id is required");
    try {
      const moved = await sessions.moveTab(payload.tab_id, payload.workspace_id);
      if (moved === "tab_not_found") return jsonResponse({ error: { code: moved, message: "no tab has that ID" } }, 404);
      if (moved === "same_workspace") return conflictResponse(moved, "the tab is already in that workspace");
      if (moved === "multi_pane_tab") return conflictResponse(moved, "only a tab with one pane can move to another workspace");
      broadcastAll({ type: "session-changed" });
      return jsonResponse({ ok: true, ...moved } satisfies TabMovedToWorkspace);
    } catch (error) {
      return errorResponse(error);
    }
  }

  // herdr's prefix+shift+t and prefix+shift+x: a tab's name, and a tab closed with every pane in it
  if (pathname === "/api/tab/rename" || pathname === "/api/tab/close" || pathname === "/api/tab/move") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<{ tab_id?: unknown; label?: unknown; insert_index?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.tab_id !== "string" || payload.tab_id.length === 0) return badRequest("missing_tab_id", "tab_id is required");
    if (pathname === "/api/tab/move" && (typeof payload.insert_index !== "number" || !Number.isSafeInteger(payload.insert_index) || payload.insert_index < 0)) {
      return badRequest("invalid_index", "insert_index must be a non-negative safe integer");
    }
    try {
      if (pathname === "/api/tab/move") {
        const moved = await tabMove(payload.tab_id, payload.insert_index as number);
        broadcastAll({ type: "session-changed" });
        return jsonResponse({ ok: true, tabs: moved.tabs } satisfies TabMoved);
      }
      if (pathname === "/api/tab/rename") {
        // herdr would keep an empty label as the tab's name, and its own tab row would show nothing
        const label = typeof payload.label === "string" ? payload.label.trim() : "";
        if (label === "") return badRequest("missing_label", "label is required");
        if (label.length > MAX_LABEL_CHARS) return badRequest("label_too_long", `label must be at most ${MAX_LABEL_CHARS} characters`);
        await tabRename(payload.tab_id, label);
        // no pane event follows a rename, so the clients are told here
        broadcastAll({ type: "session-changed" });
      } else {
        await sessions.close({ tabId: payload.tab_id });
        broadcastAll({ type: "session-changed" });
      }
      return jsonResponse({ ok: true });
    } catch (error) {
      return errorResponse(error);
    }
  }
  return null;
}
