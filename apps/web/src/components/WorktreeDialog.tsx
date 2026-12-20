/**
 * A git worktree from a workspace's row menu, as herdr's own prefix+shift+g makes one.
 * A checkout git has lost (prunable) is listed but not offered.
 */
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { GitBranch, X } from "lucide-react";

import type { AgentKind, WorkspaceInfo, WorktreeEntry, WorktreeOpened } from "../../../../packages/protocol/protocol.ts";
import { MAX_LABEL_CHARS } from "../../../../packages/protocol/labels.ts";
import { ApiError } from "@ovis/sdk/host";
import { AddAgentPanel } from "./AddAgentPanel.tsx";
import { AgentPicker, rememberAgent, rememberedAgent } from "./AgentPicker.tsx";
import { cn } from "./ui/cn.ts";
import {
  UiDialog,
  UiDialogBody,
  UiDialogFooter,
  UiDialogHeader,
  UiDialogTitle,
} from "./ui/Dialog.tsx";
import { MachineContext, useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { useT } from "../lib/i18n.ts";
import { homeRelative } from "../lib/paletteFolders.ts";
import { latestRead, READ_AGAIN_MS, READ_AGAIN_TIMES, readAgainUntil } from "../lib/latestRead.ts";
import { useSettings } from "../lib/settings.ts";
import { LaunchModelFields } from "./LaunchModelFields.tsx";
import { useLaunchAgent } from "../lib/useLaunchAgent.ts";
import { launchAgent, launchChoiceFault, permissionOptions, savedPermission, withPermission } from "../lib/agentLaunchMode.ts";
import { suggestWorktreeBranch, worktreeLabel } from "../lib/worktreeName.ts";
import {
  fetchAgentKindsCached,
  fetchHomeDirCached,
  fetchWorktreeListingCached,
  invalidateAgentKinds,
  invalidateWorktreeListing,
  peekAgentKinds,
  peekHomeDir,
  peekWorktreeListing,
} from "../lib/dialogCache.ts";
import { optimisticRoster } from "../lib/optimisticRoster.ts";

export type WorktreeDialogMode = "create" | "open";

interface Props {
  mode: WorktreeDialogMode;
  workspace: WorkspaceInfo;
  machineName?: string | undefined;
  onClose: () => void;
  onOpened: (opened: WorktreeOpened) => void;
  onOpenPane?: (paneId: string) => void;
}

interface WorktreeDraft {
  branch: string;
  base: string;
  typedLabel: string | null;
  agentKind: string;
}

const worktreeDrafts = new Map<string, WorktreeDraft>();

function worktreeDraftKey(machineId: string, workspaceId: string): string {
  return `${machineId}\n${workspaceId}`;
}

function readWorktreeDraft(key: string): WorktreeDraft | null {
  const mem = worktreeDrafts.get(key);
  if (mem !== undefined) return mem;
  try {
    const raw = window.sessionStorage?.getItem(`ovis:worktree-draft:${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WorktreeDraft>;
    if (typeof parsed.branch === "string" && typeof parsed.base === "string" && typeof parsed.agentKind === "string") {
      return { branch: parsed.branch, base: parsed.base, typedLabel: typeof parsed.typedLabel === "string" ? parsed.typedLabel : null, agentKind: parsed.agentKind };
    }
  } catch {}
  return null;
}

function writeWorktreeDraft(key: string, draft: WorktreeDraft | null): void {
  if (draft === null) {
    worktreeDrafts.delete(key);
    try { window.sessionStorage?.removeItem(`ovis:worktree-draft:${key}`); } catch {}
    return;
  }
  worktreeDrafts.set(key, draft);
  try { window.sessionStorage?.setItem(`ovis:worktree-draft:${key}`, JSON.stringify(draft)); } catch {}
}

const said = (reason: unknown): string => reason instanceof ApiError ? reason.detail : reason instanceof Error ? reason.message : String(reason);

export interface WorktreeRequest { machineId: string; machineName?: string; workspace: WorkspaceInfo; mode: WorktreeDialogMode }

export function WorktreeRequestDialog({ request, onClose, onOpened, onOpenPane }: { request: WorktreeRequest; onClose: () => void; onOpened: (opened: WorktreeOpened) => void; onOpenPane: (paneId: string) => void }) {
  return <MachineContext.Provider value={request.machineId}>
    <WorktreeDialog key={`${request.machineId}\n${request.workspace.workspace_id}\n${request.mode}`} mode={request.mode} workspace={request.workspace} machineName={request.machineName} onClose={onClose} onOpened={onOpened} onOpenPane={onOpenPane} />
  </MachineContext.Provider>;
}

export function WorktreeDialog({ mode, workspace, machineName, onClose, onOpened, onOpenPane }: Props) {
  const t = useT();
  const { settings } = useSettings();
  const id = useId();
  const machineId = useMachineId();
  const draftKey = worktreeDraftKey(machineId, workspace.workspace_id);
  const initialDraft = mode === "create" ? readWorktreeDraft(draftKey) : null;
  const { createWorktree, fetchAgentKinds, fetchDirectories, listWorktrees, openWorktree } = useMachineApi();
  const [agents, setAgents] = useState<AgentKind[]>(() => mode === "create" ? (peekAgentKinds(machineId) ?? []) : []);
  const agentLaunch = useLaunchAgent(() => initialDraft?.agentKind ?? rememberedAgent(), settings, mode === "create");
  const agentKind = agentLaunch.kind;
  const invalid = agentLaunch.checkingEffort || launchChoiceFault(agentKind, agentLaunch.selection) !== null;
  // this launch's permission mode: the agent's saved one (Settings → Permissions) until one is picked here
  const [permission, setPermission] = useState<string | null>(null);
  useEffect(() => { setPermission(null); }, [agentKind]);
  const modes = withPermission(settings, agentKind, permission);
  const permissions = permissionOptions(agentKind, t);
  const [made, setMade] = useState<WorktreeOpened | null>(null);
  const [branch, setBranch] = useState(() => initialDraft?.branch ?? suggestWorktreeBranch());
  const [base, setBase] = useState(() => initialDraft?.base ?? "");
  const [typedLabel, setTypedLabel] = useState<string | null>(() => initialDraft?.typedLabel ?? null);
  const label = typedLabel ?? worktreeLabel(branch);
  const [entries, setEntries] = useState<WorktreeEntry[] | null>(() =>
    mode === "open" ? (peekWorktreeListing(machineId, workspace.workspace_id, { repoKey: workspace.worktree?.repo_key })?.worktrees ?? null) : null,
  );
  const [home, setHome] = useState<string | null>(() => mode === "open" ? peekHomeDir(machineId) : null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const first = useRef<HTMLInputElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      (first.current ?? surface.current?.querySelector<HTMLElement>(".worktree-row, .btn"))?.focus();
      first.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [mode, entries]);
  useEffect(() => {
    if (mode !== "create") return;
    writeWorktreeDraft(draftKey, { branch, base, typedLabel, agentKind });
  }, [mode, draftKey, branch, base, typedLabel, agentKind]);

  useEffect(() => {
    if (mode !== "create") return;
    let cancelled = false;
    const latest = agentReads.current();
    fetchAgentKindsCached(machineId, fetchAgentKinds, { force: true }).then(
      (next) => {
        if (cancelled || !latest()) return;
        setAgents(next);
        agentLaunch.keepAvailable(next);
      },
      (reason: unknown) => { if (!cancelled && latest()) setError(said(reason)); },
    );
    return () => { cancelled = true; };
  }, [mode, machineId, fetchAgentKinds]);
  useEffect(() => {
    if (mode !== "open") return;
    let cancelled = false;
    fetchWorktreeListingCached(machineId, workspace.workspace_id, listWorktrees, { repoKey: workspace.worktree?.repo_key }).then(
      (listing) => { if (!cancelled) setEntries(listing.worktrees); },
      (reason: unknown) => { if (!cancelled) setError(said(reason)); },
    );
    fetchHomeDirCached(machineId, () => fetchDirectories("", false)).then((dir) => { if (!cancelled) setHome(dir); }, () => undefined);
    return () => { cancelled = true; };
  }, [mode, machineId, workspace.workspace_id, workspace.worktree?.repo_key, listWorktrees, fetchDirectories]);

  const wasAdding = useRef(false);
  useEffect(() => {
    if (adding) { wasAdding.current = true; return; }
    if (wasAdding.current && !refreshing) { wasAdding.current = false; picker.current?.focus(); }
  }, [adding, refreshing]);
  const agentReads = useRef(latestRead());
  // Its installer may still be editing the shell profile: until then the dialog says why and reads again
  // (lib/latestRead.ts)
  const readingAgain = useRef<() => void>(() => undefined);
  useEffect(() => () => readingAgain.current(), []);
  const addedAgent = (kind: string): void => {
    setAdding(false);
    setRefreshing(true);
    invalidateAgentKinds(machineId);
    readingAgain.current();
    readingAgain.current = readAgainUntil(() => { agentReads.current(); return fetchAgentKindsCached(machineId, fetchAgentKinds, { force: true }); }, {
      every: READ_AGAIN_MS,
      times: READ_AGAIN_TIMES,
      later: (run, ms) => { const timer = window.setTimeout(run, ms); return () => window.clearTimeout(timer); },
      apply: (outcome, last) => {
        if (!mounted.current) return true;
        if (outcome.kind === "answer") {
          setAgents(outcome.value);
          if (outcome.value.some((agent) => agent.kind === kind)) { agentLaunch.pick(kind); setError(null); setRefreshing(false); return true; }
        }
        if (!last) { setError(t("It is installed. Waiting for this PC to offer it here…")); return false; }
        if (outcome.kind === "failed") setError(said(outcome.reason));
        else setError(t("It is installed, but this PC does not offer it here yet. Restart Ovis on the PC, or start it in a terminal tab."));
        setRefreshing(false);
        return true;
      },
    });
  };

  const run = async (status: string, request: () => Promise<WorktreeOpened>): Promise<void> => {
    if (pending) return;
    setPending(status);
    setError(null);
    const sent = mode === "create" ? worktreeDrafts.get(draftKey) : undefined;
    try {
      const result = await request();
      if (mode === "create" && worktreeDrafts.get(draftKey) === sent) writeWorktreeDraft(draftKey, null);
      const cachedListing = peekWorktreeListing(machineId, workspace.workspace_id, { repoKey: workspace.worktree?.repo_key });
      invalidateWorktreeListing(machineId, { workspaceId: workspace.workspace_id, repoKey: workspace.worktree?.repo_key ?? cachedListing?.source?.repo_key });
      if (!result.already_open) {
        optimisticRoster.injectProvisionalWorktree(machineId, workspace, result, {
          label: mode === "create" ? label.trim() || null : null,
          agent: mode === "create" && agentKind && result.agent_started !== false ? agentKind : null,
          repoSource: cachedListing?.source ?? null,
        });
      }
      if (!mounted.current) return;
      if (result.agent_started === false && result.error) {
        setMade(result);
        setError(result.error.message);
        setPending(null);
        return;
      }
      onOpened(result);
    } catch (reason: unknown) {
      if (!mounted.current) return;
      setError(reason instanceof ApiError && reason.code === "repository_without_commits" ? t("This repository has no commits yet. Make its first commit, then a worktree.") : said(reason));
      setPending(null);
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (made) { onOpened(made); return; }
    if (refreshing) return;
    const name = branch.trim();
    if (!name || invalid) return;
    void run(t("Creating the checkout…"), async () => {
      const result = await createWorktree({ workspace_id: workspace.workspace_id, branch: name, base: base.trim() || null, label: label.trim() || null, agent: launchAgent(agentKind, modes, agentLaunch.selection) });
      if (!agentKind || result.agent_started === true) rememberAgent(agentKind);
      return result;
    });
  };
  const open = (entry: WorktreeEntry): void => {
    void run(t("Opening…"), () => openWorktree({ workspace_id: workspace.workspace_id, path: entry.path }));
  };
  const cancelWorktree = (): void => {
    if (mode === "create") writeWorktreeDraft(draftKey, null);
    onClose();
  };

  const locked = pending !== null || made !== null || refreshing;
  const targetName = `${workspace.label} · ${machineName ?? machineId}`;
  const title = adding
    ? t("Install an agent · {name}", { name: targetName })
    : mode === "create"
      ? t("New worktree · {name}", { name: targetName })
      : t("Open worktree · {name}", { name: targetName });
  const others = entries?.filter((entry) => entry.open_workspace_id !== workspace.workspace_id) ?? null;

  return (
    <UiDialog
      open
      onClose={onClose}
      busy={pending !== null}
      surfaceRef={surface}
      initialFocus={mode === "create" ? first : undefined}
      aria-labelledby={`${id}-title`}
      className="worktree-modal w-[min(100%,var(--dialog-w-form))] max-[640px]:w-full max-[640px]:[&_.btn]:h-[var(--touch-target)] max-[640px]:[&_.btn]:min-h-[var(--touch-target)] max-[640px]:[&_.icon-button]:h-[var(--touch-target)] max-[640px]:[&_.icon-button]:min-h-[var(--touch-target)] max-[640px]:[&_.icon-button]:min-w-[var(--touch-target)] max-[640px]:[&_.input]:h-[var(--touch-target)] max-[640px]:[&_.input]:min-h-[var(--touch-target)] max-[640px]:[&_.select]:h-[var(--touch-target)] max-[640px]:[&_.select]:min-h-[var(--touch-target)]"
      render={<form onSubmit={submit} />}
    >
      <UiDialogHeader>
        <UiDialogTitle id={`${id}-title`} title={title}>{title}</UiDialogTitle>
        <button type="button" className="icon-button" aria-label={t("Close worktree dialog")} title={t("Close worktree dialog")} disabled={pending !== null} onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </UiDialogHeader>
      {adding ? <UiDialogBody>
        <AddAgentPanel onReady={addedAgent} onOpenTerminal={(paneId) => { if (onOpenPane) onOpenPane(paneId); else onClose(); }} onBack={() => setAdding(false)} />
      </UiDialogBody> : <><UiDialogBody>
        {mode === "create" ? (
          <>
            <p className="worktree-lead m-0 mb-4 text-sm text-text">{t("A git worktree of this repository, checked out under herdr's worktree folder and opened as a workspace next to this one.")}</p>
            <label className="field">
              <span className="field-label">{t("Branch")}</span>
              <input ref={first} className="input worktree-code-input font-mono" value={branch} disabled={locked} required autoComplete="off" spellCheck={false} onChange={(event) => setBranch(event.target.value)} />
              <span className="field-hint">{t("A new branch, or an existing one to check out")}</span>
            </label>
            <label className="field">
              <span className="field-label">{t("Start from")}</span>
              <input className="input worktree-code-input font-mono" value={base} disabled={locked} autoComplete="off" spellCheck={false} placeholder="HEAD" onChange={(event) => setBase(event.target.value)} />
              <span className="field-hint">{t("A branch, tag or commit; HEAD when empty. Ignored when the branch exists.")}</span>
            </label>
            <label className="field">
              <span className="field-label">{t("Name")}</span>
              <input className="input" value={label} maxLength={MAX_LABEL_CHARS} disabled={locked} autoComplete="off" onChange={(event) => setTypedLabel(event.target.value)} />
              <span className="field-hint">{t("Workspace label; follows the branch until you change it")}</span>
            </label>
            <div className="field">
              <span className="field-label" id={`${id}-agent`}>{t("Agent")}</span>
              <AgentPicker ref={picker} agents={agents} value={agentKind} disabled={locked} labelledBy={`${id}-agent`} addAgent={{ label: t("Add another agent…"), onSelect: () => setAdding(true) }} onChange={agentLaunch.pick} />
            </div>
            {permissions !== null && <label className="field">
              <span className="field-label">{t("Permissions")}</span>
              <select className="select" value={savedPermission(modes, agentKind)} disabled={locked} onChange={(event) => setPermission(event.target.value)}>
                {permissions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
              <span className="field-hint">{t("This launch only")}</span>
            </label>}
            <LaunchModelFields key={agentKind} agent={agentKind} name={agents.find(({ kind }) => kind === agentKind)?.label ?? agentKind}
              prefix="worktree" selection={agentLaunch.selection} catalog={agentLaunch.catalog} disabled={locked} onChange={agentLaunch.change} />
          </>
        ) : others === null && !error ? (
          <p className="field-hint" role="status">{t("Reading worktrees…")}</p>
        ) : others && others.length === 0 ? (
          <p className="field-hint worktree-empty m-0">{t("No other worktrees of this repository.")}</p>
        ) : others && (
          <ul className="worktree-list m-0 flex list-none flex-col gap-1 p-0">
            {others.map((entry) => {
              const branchText = entry.branch ?? (entry.is_detached ? t("Detached HEAD") : entry.label);
              const displayPath = home === null ? entry.path : homeRelative(entry.path, home);
              const pathTitle = displayPath === entry.path ? entry.path : `${displayPath} (${entry.path})`;
              return (
                <li key={entry.path}>
                  <button
                    type="button"
                    className="worktree-row flex min-h-[var(--row-h)] w-full cursor-pointer touch-manipulation items-center gap-3 rounded-md border border-border bg-transparent px-3 py-2 text-left font-[inherit] text-text hover:enabled:bg-hover hover:enabled:text-text-strong focus-visible:bg-hover focus-visible:text-text-strong focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] disabled:cursor-default disabled:opacity-60"
                    title={pathTitle}
                    disabled={pending !== null || entry.is_prunable}
                    onClick={() => open(entry)}
                  >
                    <GitBranch className="h-[var(--icon-size)] w-[var(--icon-size)] flex-none text-text-dim" aria-hidden="true" />
                    <span className="worktree-copy flex min-w-0 flex-auto flex-col gap-1">
                      <span className={cn("worktree-branch truncate text-sm font-medium text-text-strong", entry.branch !== null && "is-literal font-mono")} title={branchText}>{branchText}</span>
                      <span className="worktree-path truncate text-left font-mono text-xs text-text-dim [direction:rtl]" title={pathTitle}><span dir="ltr">{displayPath}</span></span>
                    </span>
                    {entry.open_workspace_id ? <span className="pill inline-flex flex-none items-center h-[var(--chip-h)] px-[var(--space-2)] border [border-width:var(--hairline)] border-border rounded-pill font-mono text-xs [font-variant-numeric:var(--font-numeric)] text-text-dim whitespace-nowrap">{t("Already open")}</span> : entry.is_prunable && <span className="pill inline-flex flex-none items-center h-[var(--chip-h)] px-[var(--space-2)] border [border-width:var(--hairline)] border-border rounded-pill font-mono text-xs [font-variant-numeric:var(--font-numeric)] text-text-dim whitespace-nowrap">{t("Checkout missing")}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {pending && <p className="field-hint" role="status">{pending}</p>}
        {error && <p className="field-hint worktree-error text-status-blocked [overflow-wrap:anywhere]" role="alert">{error}</p>}
      </UiDialogBody>
      <UiDialogFooter>
        <button type="button" className="btn btn-ghost" disabled={pending !== null} onClick={cancelWorktree}>{t("Cancel")}</button>
        {mode === "create" && <button type="submit" className="btn btn-primary" disabled={pending !== null || refreshing || (!made && (!branch.trim() || invalid))}>{t(made ? "Open" : "Create worktree")}</button>}
      </UiDialogFooter></>}
    </UiDialog>
  );
}
