import type { AgentKind, DirectoryListing, SlashCommand, WorktreeListing } from "../../../../packages/protocol/protocol.ts";

interface TimedEntry<T> {
  readonly value: T;
  readonly fetchedAt: number;
  readonly fetchRef: typeof globalThis.fetch | undefined;
  readonly docRef: object | undefined;
}

interface WorktreeEntryRecord extends TimedEntry<WorktreeListing> {
  readonly lifetime: string | undefined;
}

const AGENTS_TTL_MS = 60_000;
const AGENTS_PREFETCH_FRESH_MS = 10_000;
const HOME_TTL_MS = 5 * 60_000;
const COMMANDS_TTL_MS = 60_000;
const WORKTREE_TTL_MS = 30_000;
const WORKTREE_REUSE_FRESH_MS = 3_000;

const agentKinds = new Map<string, TimedEntry<AgentKind[]>>();
const agentKindsInFlight = new Map<string, Promise<AgentKind[]>>();

const homeDirs = new Map<string, TimedEntry<string>>();
const homeDirsInFlight = new Map<string, Promise<string>>();

const agentCommands = new Map<string, TimedEntry<SlashCommand[]>>();
const agentCommandsInFlight = new Map<string, Promise<SlashCommand[]>>();

const worktreesByWorkspace = new Map<string, WorktreeEntryRecord>();
const worktreesByRepo = new Map<string, WorktreeEntryRecord>();
const worktreesInFlight = new Map<string, Promise<WorktreeListing>>();

const currentFetch = (): typeof globalThis.fetch | undefined =>
  typeof globalThis.fetch === "function" ? globalThis.fetch : undefined;
const currentDoc = (): object | undefined =>
  typeof document === "object" && document !== null ? document : undefined;

function entryValid<T>(entry: TimedEntry<T> | undefined, maxAgeMs: number): entry is TimedEntry<T> {
  if (!entry) return false;
  if (entry.fetchRef !== currentFetch() || entry.docRef !== currentDoc()) return false;
  return Date.now() - entry.fetchedAt <= maxAgeMs;
}

const commandKey = (machineId: string, agent: string, cwd: string | null): string => `${machineId}\0${agent}\0${cwd ?? ""}`;
const workspaceKey = (machineId: string, workspaceId: string): string => `${machineId}\0${workspaceId}`;
const repoCacheKey = (machineId: string, repoKey: string): string => `${machineId}\0${repoKey}`;

export function peekAgentKinds(machineId: string): AgentKind[] | null {
  const entry = agentKinds.get(machineId);
  return entryValid(entry, AGENTS_TTL_MS) ? entry.value : null;
}

export function setAgentKindsCache(machineId: string, kinds: AgentKind[]): void {
  agentKinds.set(machineId, { value: kinds, fetchedAt: Date.now(), fetchRef: currentFetch(), docRef: currentDoc() });
}

export function invalidateAgentKinds(machineId: string): void {
  agentKinds.delete(machineId);
  agentKindsInFlight.delete(machineId);
}

export function fetchAgentKindsCached(
  machineId: string,
  fetcher: () => Promise<AgentKind[]>,
  opts?: { force?: boolean; freshMs?: number },
): Promise<AgentKind[]> {
  const freshMs = opts?.freshMs ?? AGENTS_PREFETCH_FRESH_MS;
  if (!opts?.force) {
    const cached = agentKinds.get(machineId);
    if (entryValid(cached, freshMs)) return Promise.resolve(cached.value);
    const pending = agentKindsInFlight.get(machineId);
    if (pending) return pending;
  }
  const ref = currentFetch();
  const doc = currentDoc();
  const request = fetcher().then((result) => {
    if (currentFetch() === ref && currentDoc() === doc) agentKinds.set(machineId, { value: result, fetchedAt: Date.now(), fetchRef: ref, docRef: doc });
    return result;
  }).finally(() => {
    if (agentKindsInFlight.get(machineId) === request) agentKindsInFlight.delete(machineId);
  });
  agentKindsInFlight.set(machineId, request);
  return request;
}

export function prefetchAgentKinds(machineId: string, fetcher: () => Promise<AgentKind[]>): void {
  const cached = agentKinds.get(machineId);
  if (entryValid(cached, AGENTS_TTL_MS) || agentKindsInFlight.has(machineId)) return;
  void fetchAgentKindsCached(machineId, fetcher, { freshMs: AGENTS_TTL_MS }).catch(() => undefined);
}

export function peekHomeDir(machineId: string): string | null {
  const entry = homeDirs.get(machineId);
  return entryValid(entry, HOME_TTL_MS) ? entry.value : null;
}

export function fetchHomeDirCached(
  machineId: string,
  fetcher: () => Promise<Pick<DirectoryListing, "home">>,
): Promise<string> {
  const cached = homeDirs.get(machineId);
  if (entryValid(cached, HOME_TTL_MS)) return Promise.resolve(cached.value);
  const pending = homeDirsInFlight.get(machineId);
  if (pending) return pending;
  const ref = currentFetch();
  const doc = currentDoc();
  const request = fetcher().then((listing) => {
    if (currentFetch() === ref && currentDoc() === doc) homeDirs.set(machineId, { value: listing.home, fetchedAt: Date.now(), fetchRef: ref, docRef: doc });
    return listing.home;
  }).finally(() => {
    if (homeDirsInFlight.get(machineId) === request) homeDirsInFlight.delete(machineId);
  });
  homeDirsInFlight.set(machineId, request);
  return request;
}

export function peekAgentCommands(machineId: string, agent: string, cwd: string | null): SlashCommand[] | null {
  const entry = agentCommands.get(commandKey(machineId, agent, cwd));
  return entryValid(entry, COMMANDS_TTL_MS) ? entry.value : null;
}

export function fetchAgentCommandsCached(
  machineId: string,
  agent: string,
  cwd: string | null,
  fetcher: (agent: string, cwd: string | null) => Promise<SlashCommand[]>,
): Promise<SlashCommand[]> {
  const key = commandKey(machineId, agent, cwd);
  const pending = agentCommandsInFlight.get(key);
  if (pending) return pending;
  const ref = currentFetch();
  const doc = currentDoc();
  const request = fetcher(agent, cwd).then((commands) => {
    if (currentFetch() === ref && currentDoc() === doc) agentCommands.set(key, { value: commands, fetchedAt: Date.now(), fetchRef: ref, docRef: doc });
    return commands;
  }).finally(() => {
    if (agentCommandsInFlight.get(key) === request) agentCommandsInFlight.delete(key);
  });
  agentCommandsInFlight.set(key, request);
  return request;
}

export function recordWorktreeListing(
  machineId: string,
  workspaceId: string,
  listing: WorktreeListing,
  lifetime?: string,
): void {
  const record: WorktreeEntryRecord = {
    value: listing,
    fetchedAt: Date.now(),
    fetchRef: currentFetch(),
    docRef: currentDoc(),
    lifetime,
  };
  worktreesByWorkspace.set(workspaceKey(machineId, workspaceId), record);
  if (listing.source?.repo_key) {
    worktreesByRepo.set(repoCacheKey(machineId, listing.source.repo_key), record);
  }
  if (listing.source?.source_workspace_id) {
    worktreesByWorkspace.set(workspaceKey(machineId, listing.source.source_workspace_id), record);
  }
  for (const entry of listing.worktrees ?? []) {
    if (entry.open_workspace_id) {
      worktreesByWorkspace.set(workspaceKey(machineId, entry.open_workspace_id), record);
    }
  }
}

export function peekWorktreeListing(
  machineId: string,
  workspaceId: string,
  opts?: { repoKey?: string | undefined; lifetime?: string | undefined; maxAgeMs?: number },
): WorktreeListing | null {
  const maxAge = opts?.maxAgeMs ?? WORKTREE_TTL_MS;
  const check = (record: WorktreeEntryRecord | undefined): WorktreeListing | null => {
    if (!entryValid(record, maxAge)) return null;
    if (opts?.lifetime !== undefined && record.lifetime !== undefined && record.lifetime !== opts.lifetime) return null;
    return record.value;
  };
  const direct = check(worktreesByWorkspace.get(workspaceKey(machineId, workspaceId)));
  if (direct) return direct;
  if (opts?.repoKey) return check(worktreesByRepo.get(repoCacheKey(machineId, opts.repoKey)));
  return null;
}

export function fetchWorktreeListingCached(
  machineId: string,
  workspaceId: string,
  fetcher: (workspaceId: string) => Promise<WorktreeListing>,
  opts?: { repoKey?: string | undefined; lifetime?: string | undefined; force?: boolean; freshMs?: number },
): Promise<WorktreeListing> {
  const freshMs = opts?.freshMs ?? WORKTREE_REUSE_FRESH_MS;
  if (!opts?.force) {
    const cached = peekWorktreeListing(machineId, workspaceId, { repoKey: opts?.repoKey, lifetime: opts?.lifetime, maxAgeMs: freshMs });
    if (cached) return Promise.resolve(cached);
    const key = workspaceKey(machineId, workspaceId);
    const pending = worktreesInFlight.get(key);
    if (pending) return pending;
  }
  const key = workspaceKey(machineId, workspaceId);
  const ref = currentFetch();
  const doc = currentDoc();
  const request = fetcher(workspaceId).then((listing) => {
    if (currentFetch() === ref && currentDoc() === doc) recordWorktreeListing(machineId, workspaceId, listing, opts?.lifetime);
    return listing;
  }).finally(() => {
    if (worktreesInFlight.get(key) === request) worktreesInFlight.delete(key);
  });
  worktreesInFlight.set(key, request);
  return request;
}

export function prefetchWorktreeListing(
  machineId: string,
  workspaceId: string,
  fetcher: (workspaceId: string) => Promise<WorktreeListing>,
  opts?: { repoKey?: string | undefined; lifetime?: string | undefined },
): void {
  const cached = peekWorktreeListing(machineId, workspaceId, { repoKey: opts?.repoKey, lifetime: opts?.lifetime, maxAgeMs: WORKTREE_TTL_MS });
  if (cached || worktreesInFlight.has(workspaceKey(machineId, workspaceId))) return;
  void fetchWorktreeListingCached(machineId, workspaceId, fetcher, { ...opts, freshMs: WORKTREE_TTL_MS }).catch(() => undefined);
}

export function invalidateWorktreeListing(
  machineId: string,
  target: { workspaceId?: string | undefined; repoKey?: string | undefined },
): void {
  if (target.workspaceId) {
    const key = workspaceKey(machineId, target.workspaceId);
    const existing = worktreesByWorkspace.get(key);
    worktreesByWorkspace.delete(key);
    worktreesInFlight.delete(key);
    const derivedRepoKey = target.repoKey ?? existing?.value.source?.repo_key;
    if (derivedRepoKey) {
      worktreesByRepo.delete(repoCacheKey(machineId, derivedRepoKey));
      for (const [wsKey, entry] of worktreesByWorkspace) {
        if (wsKey.startsWith(`${machineId}\0`) && entry.value.source?.repo_key === derivedRepoKey) {
          worktreesByWorkspace.delete(wsKey);
        }
      }
    }
    return;
  }
  if (target.repoKey) {
    worktreesByRepo.delete(repoCacheKey(machineId, target.repoKey));
    for (const [wsKey, entry] of worktreesByWorkspace) {
      if (wsKey.startsWith(`${machineId}\0`) && entry.value.source?.repo_key === target.repoKey) {
        worktreesByWorkspace.delete(wsKey);
      }
    }
  }
}

export function clearDialogCache(): void {
  agentKinds.clear();
  agentKindsInFlight.clear();
  homeDirs.clear();
  homeDirsInFlight.clear();
  agentCommands.clear();
  agentCommandsInFlight.clear();
  worktreesByWorkspace.clear();
  worktreesByRepo.clear();
  worktreesInFlight.clear();
}
