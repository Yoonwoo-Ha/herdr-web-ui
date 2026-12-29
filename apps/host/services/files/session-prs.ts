/**
 * Extracts GitHub pull request references mentioned in an agent pane's native conversation
 * transcript (off the terminal I/O path), so sessions running on `main` (e.g. omo, Claude,
 * Codex) still surface the PRs they created or worked on in the sidebar.
 */
import type { ConversationTurn } from "../../../../packages/protocol/conversation.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import type { RecognizedConversation } from "../../agents/common/conversation-shared.ts";
import { snapshotProcessInfo } from "../../herdr/client.ts";
import { paneConversation } from "../../panes/conversation.ts";

export type SessionConversationReader = (paneId: string) => Promise<RecognizedConversation>;

export interface SessionPullRequestRef {
  repo: string;
  number: number;
}

const MAX_SESSION_PRS_PER_WORKSPACE = 8;
const PANE_READ_CONCURRENCY = 4;
const PANE_READ_TIMEOUT_MS = 2_500;
const PANE_PR_CACHE_MAX = 128;

const GITHUB_PR_URL_RE = /https?:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9_.-]{0,99})\/([A-Za-z0-9][A-Za-z0-9_.-]{0,99})\/pull\/([1-9][0-9]{0,9})(?=$|[/?#)\]>'".,;:\s])/gi;

const SHELL_TOOL_NAMES = new Set([
  "bash",
  "shell",
  "sh",
  "zsh",
  "terminal",
  "exec",
  "exec_command",
  "run_command",
  "run_shell_command",
  "command",
]);

const PR_COMMAND_HINT_RE = /\b(?:gh|merge-request|pr-merge|git)\b|github\.com\/[^\s/]+\/[^\s/]+\/pull\//i;

const BARE_SHELL_PROCESSES = new Set([
  "bash",
  "zsh",
  "sh",
  "fish",
  "dash",
  "ksh",
  "tcsh",
  "csh",
  "pwsh",
  "powershell",
  "powershell.exe",
  "cmd",
  "cmd.exe",
  "login",
  "-bash",
  "-zsh",
  "-sh",
  "-fish",
]);

const paneRefCache = new Map<string, { version: string; refs: SessionPullRequestRef[] }>();

function extractRefsFromTextNewestFirst(text: string): SessionPullRequestRef[] {
  const found: SessionPullRequestRef[] = [];
  for (const match of text.matchAll(GITHUB_PR_URL_RE)) {
    const owner = match[1]!;
    const rawRepo = match[2]!.replace(/\.git$/i, "");
    const rawNum = match[3]!;
    if (!rawRepo || owner.includes("..") || rawRepo.includes("..")) continue;
    const number = Number.parseInt(rawNum, 10);
    if (!Number.isSafeInteger(number) || number <= 0) continue;
    found.push({ repo: `${owner}/${rawRepo}`, number });
  }
  found.reverse();
  return found;
}

/**
 * Extracts up to `maxCount` distinct GitHub PR references from normalized conversation turns,
 * ordered most-recent first. Scans user/assistant text parts and shell tool calls involving
 * git/gh/PR commands, ignoring ordinary file-read tools so changelogs/docs do not pollute links.
 */
export function extractPullRequestRefsFromTurns(
  turns: readonly ConversationTurn[],
  maxCount = MAX_SESSION_PRS_PER_WORKSPACE,
): SessionPullRequestRef[] {
  if (maxCount <= 0 || turns.length === 0) return [];
  const seen = new Set<string>();
  const refs: SessionPullRequestRef[] = [];

  const recordText = (text: string): boolean => {
    if (!text || !text.includes("github.com/")) return false;
    for (const ref of extractRefsFromTextNewestFirst(text)) {
      const key = `${ref.repo.toLowerCase()}#${ref.number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(ref);
      if (refs.length >= maxCount) return true;
    }
    return false;
  };

  for (let t = turns.length - 1; t >= 0; t -= 1) {
    const turn = turns[t]!;
    for (let p = turn.parts.length - 1; p >= 0; p -= 1) {
      const part = turn.parts[p]!;
      if (part.kind === "text") {
        if (recordText(part.text)) return refs;
      } else if (part.kind === "tool") {
        if (!SHELL_TOOL_NAMES.has(part.name.toLowerCase())) continue;
        if (!PR_COMMAND_HINT_RE.test(part.input) && !PR_COMMAND_HINT_RE.test(part.summary)) continue;
        if (recordText(part.output) || recordText(part.input) || recordText(part.summary)) return refs;
      }
    }
  }
  return refs;
}

function isCandidateAgentPane(pane: SessionSnapshot["panes"][number]): boolean {
  if (pane.agent || pane.display_agent || pane.agent_kind || pane.agent_session) return true;
  const info = snapshotProcessInfo(pane);
  if (!info?.foreground_processes?.length) return false;
  return info.foreground_processes.some((proc) => {
    const raw = (proc.name || proc.argv?.[0] || "").trim();
    const base = raw.split(/[\\/]/).pop()?.toLowerCase() ?? "";
    return base !== "" && !BARE_SHELL_PROCESSES.has(base);
  });
}

function cachePaneRefs(paneId: string, version: string, refs: SessionPullRequestRef[]): void {
  if (paneRefCache.has(paneId)) paneRefCache.delete(paneId);
  paneRefCache.set(paneId, { version, refs });
  if (paneRefCache.size > PANE_PR_CACHE_MAX) {
    const oldest = paneRefCache.keys().next().value;
    if (oldest !== undefined) paneRefCache.delete(oldest);
  }
}

async function readPanePrRefs(paneId: string, readConversation: SessionConversationReader): Promise<SessionPullRequestRef[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const conversation = await Promise.race([
      readConversation(paneId),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), PANE_READ_TIMEOUT_MS);
      }),
    ]);
    if (!conversation) return [];
    const cached = paneRefCache.get(paneId);
    if (cached && cached.version === conversation.version) return cached.refs;
    const refs = extractPullRequestRefsFromTurns(conversation.turns, MAX_SESSION_PRS_PER_WORKSPACE);
    cachePaneRefs(paneId, conversation.version, refs);
    return refs;
  } catch {
    return [];
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Best-effort extraction of PR links referenced in active agent conversations per workspace.
 * Runs off the terminal I/O path with bounded concurrency and per-pane timeout.
 */
export async function readWorkspaceSessionPrRefs(
  snapshot: SessionSnapshot,
  readConversation: SessionConversationReader = (paneId) => paneConversation(paneId),
): Promise<Map<string, SessionPullRequestRef[]>> {
  const candidates = snapshot.panes.filter(isCandidateAgentPane);
  const byWorkspace = new Map<string, SessionPullRequestRef[]>();
  if (candidates.length === 0) return byWorkspace;

  const results = new Array<SessionPullRequestRef[]>(candidates.length);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < candidates.length) {
      const idx = cursor++;
      const pane = candidates[idx]!;
      results[idx] = await readPanePrRefs(pane.pane_id, readConversation);
    }
  };

  const workerCount = Math.min(PANE_READ_CONCURRENCY, candidates.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  for (let i = 0; i < candidates.length; i += 1) {
    const workspaceId = candidates[i]!.workspace_id;
    const refs = results[i] ?? [];
    if (refs.length === 0) continue;
    const list = byWorkspace.get(workspaceId) ?? [];
    const seen = new Set(list.map((r) => `${r.repo.toLowerCase()}#${r.number}`));
    for (const ref of refs) {
      if (list.length >= MAX_SESSION_PRS_PER_WORKSPACE) break;
      const key = `${ref.repo.toLowerCase()}#${ref.number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(ref);
    }
    if (list.length > 0) byWorkspace.set(workspaceId, list);
  }

  return byWorkspace;
}
