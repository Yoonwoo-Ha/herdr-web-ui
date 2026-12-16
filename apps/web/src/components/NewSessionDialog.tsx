import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { FolderOpen, GitBranch, X } from "lucide-react";

import type { AgentKind, SlashCommand } from "../../../../packages/protocol/protocol.ts";
import type { GitResolveResponse } from "../../../../packages/protocol/pull-request.ts";
import { MAX_LABEL_CHARS } from "../../../../packages/protocol/labels.ts";
import { ApiError } from "@ovis/sdk/host";
import { AddAgentPanel } from "./AddAgentPanel.tsx";
import { AgentPicker, rememberAgent, rememberedAgent } from "./AgentPicker.tsx";
import { DirectoryBrowser, homeRelative } from "./DirectoryBrowser.tsx";
import { RecentFolderChips } from "./RecentFolderChips.tsx";
import { Toggle } from "./SettingsControls.tsx";
import { cn } from "./ui/cn.ts";
import {
  UiDialog,
  UiDialogBody,
  UiDialogFooter,
  UiDialogHeader,
  UiDialogTitle,
} from "./ui/Dialog.tsx";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { useAgentSkills } from "../lib/useAgentSkills.ts";
import { useT } from "../lib/i18n.ts";
import { latestRead, READ_AGAIN_MS, READ_AGAIN_TIMES, readAgainUntil } from "../lib/latestRead.ts";
import { loadSettings, useSettings } from "../lib/settings.ts";
import { assignAgentGroup, folderAgentGroup, rememberFolderAgentGroup } from "../lib/namedAgentGroups.ts";
import { sidebarPinKey } from "../lib/sidebarPins.ts";
import { learnTabLabel } from "../lib/tabLabels.ts";
import { launchCapabilities, launchDefaults, modelSuggestions, permissionOptions, savedPermission, withPermission } from "../lib/agentLaunchMode.ts";
import { MAX_COMPOSER_CHARS } from "../lib/compose.ts";
import { createRequest, dialogLaunch, firstMessageOutcome, startNewSession } from "../lib/newSession.ts";
import { useMachineSessions } from "../lib/machineSessionContext.tsx";
import { composerDrafts } from "../lib/composerDraft.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { inFlightGuard } from "../lib/sessionHistory.ts";
import { userErrorMessage, type UserError } from "../lib/userError.ts";
import { catchTypeAhead } from "../lib/typeAhead.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { passingFolder, recentDirectories } from "../lib/recent-directories.ts";
import { serverIdOfPath } from "../lib/shellMode.ts";
import { fetchAgentKindsCached, invalidateAgentKinds, peekAgentKinds } from "../lib/dialogCache.ts";
import { optimisticRoster } from "../lib/optimisticRoster.ts";

export interface NewTabTarget {
  workspaceId: string;
  workspaceLabel: string;
  cwd: string | null;
  number: number;
}

export interface NewSessionDialogProps {
  open: boolean;
  machineName?: string;
  defaultCwd: string | null;
  tab?: NewTabTarget | null;
  onClose: () => void;
  onPending?: (pending: boolean) => void;
  onCreated: (paneId: string, agentStarted: boolean, messageWaits?: boolean) => void;
  prefill?: DialogFields | null;
  onDraft?: (fields: DialogFields) => void;
  worktrees?: readonly string[];
  onOpenPane?: (paneId: string) => void;
  /** this device only watches: a setup types into the PC's terminal, so Add another agent is not offered */
  watching?: boolean;
  groupKept?: (groupOf: Readonly<Record<string, string>>) => ReadonlySet<string>;
}

export interface DialogFields {
  cwd: string | null;
  name: string | null;
  agent: string | null;
  gitUrl?: string | null;
}

interface NewSessionDraft {
  cwd: string;
  cwdEdited: boolean;
  name: string;
  prompt: string;
}

const newSessionDrafts = new Map<string, NewSessionDraft>();

// the hosted shell keeps every server under one origin (/s/<server_id>/), so one tab's sessionStorage spans them:
// a draft is the server's it was typed for, never offered to the next one opened in that tab
function newSessionDraftKey(machineId: string, tab: NewTabTarget | null): string {
  const server = serverIdOfPath(window.location?.pathname ?? "") ?? "";
  return `${server}\n${machineId}\n${tab ? `tab:${tab.workspaceId}` : "workspace"}`;
}

function readNewSessionDraft(key: string): NewSessionDraft | null {
  const mem = newSessionDrafts.get(key);
  if (mem !== undefined) return mem;
  try {
    const raw = window.sessionStorage?.getItem(`ovis:new-session-draft:${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<NewSessionDraft>;
    if (typeof parsed.cwd === "string" && typeof parsed.name === "string" && typeof parsed.prompt === "string") {
      return { cwd: parsed.cwd, cwdEdited: parsed.cwdEdited === true, name: parsed.name, prompt: parsed.prompt };
    }
  } catch {}
  return null;
}

function writeNewSessionDraft(key: string, draft: NewSessionDraft | null): void {
  if (draft === null || (!draft.cwdEdited && draft.name === "" && draft.prompt === "")) {
    newSessionDrafts.delete(key);
    try { window.sessionStorage?.removeItem(`ovis:new-session-draft:${key}`); } catch {}
    return;
  }
  newSessionDrafts.set(key, draft);
  try { window.sessionStorage?.setItem(`ovis:new-session-draft:${key}`, JSON.stringify(draft)); } catch {}
}

export function clearNewSessionDrafts(): void {
  newSessionDrafts.clear();
  try {
    for (const key of Object.keys(window.sessionStorage ?? {})) {
      if (key.startsWith("ovis:new-session-draft:")) window.sessionStorage.removeItem(key);
    }
  } catch {}
}

/** how long the fields rest before the address follows them: Safari refuses a burst of history writes */
const DRAFT_MS = 400;

function directoryBasename(value: string): string {
  const trimmed = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return trimmed.split("/").pop() || value;
}

const skillToken = (skill: SlashCommand): string => `${skill.trigger ?? "/"}${skill.name}`;

export function insertToken(text: string, at: number, token: string): { text: string; caret: number } {
  const before = text.slice(0, at);
  const after = text.slice(at);
  const lead = before !== "" && !/\s$/.test(before) ? " " : "";
  const trail = after === "" || !/^\s/.test(after) ? " " : "";
  const head = `${before}${lead}${token}${trail}`;
  return { text: `${head}${after}`.slice(0, MAX_COMPOSER_CHARS), caret: Math.min(head.length, MAX_COMPOSER_CHARS) };
}

export function NewSessionDialog({ open, defaultCwd, tab = null, onClose, onPending, onCreated, machineName, prefill = null, onDraft, worktrees = [], onOpenPane, watching = false, groupKept }: NewSessionDialogProps) {
  const t = useT();
  const { settings, update: updateSettings } = useSettings();
  const machineId = useMachineId();
  const { createTab, createWorkspace, createWorktree, resolveGitTarget, cloneRepository, fetchAgentKinds, fetchAgentCommands } = useMachineApi();
  const machineSessions = useMachineSessions();
  const [sourceMode, setSourceMode] = useState<"folder" | "git">("folder");
  const [gitInput, setGitInput] = useState("");
  const [gitResolving, setGitResolving] = useState(false);
  const [gitResolved, setGitResolved] = useState<GitResolveResponse | null>(null);
  const [gitError, setGitError] = useState<string | null>(null);
  const [gitTargetDir, setGitTargetDir] = useState("");
  const [gitEditingDir, setGitEditingDir] = useState(false);
  const [gitPrAction, setGitPrAction] = useState<"worktree" | "ask">("worktree");
  const [pendingStep, setPendingStep] = useState<string | null>(null);
  const promptEdited = useRef(false);
  const gitFieldRef = useRef<HTMLInputElement>(null);
  const [agents, setAgents] = useState<AgentKind[]>(() => peekAgentKinds(machineId) ?? []);
  const [agentKind, setAgentKind] = useState(rememberedAgent);
  const [cwd, setCwd] = useState(defaultCwd ?? "");
  const [name, setName] = useState("");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const modelEdited = useRef(false);
  const effortEdited = useRef(false);
  const [ultracode, setUltracode] = useState(false);
  const [prompt, setPrompt] = useState("");
  const cwdEdited = useRef(false);
  const draftKey = newSessionDraftKey(machineId, tab);
  const groupNames = settings.agentNamedGroups ? settings.agentGroupNames : [];
  const [group, setGroup] = useState("");
  const [groupPicked, setGroupPicked] = useState(false);
  const skillFolder = tab ? tab.cwd : cwd.trim() || null;
  const [skills, setSkills] = useAgentSkills(open, agentKind, skillFolder, fetchAgentCommands, t, machineId);
  const [pending, setPending] = useState(false);
  const onPendingRef = useRef(onPending);
  onPendingRef.current = onPending;
  useEffect(() => {
    onPendingRef.current?.(pending);
    return () => onPendingRef.current?.(false);
  }, [pending]);
  const [error, setError] = useState<UserError | null>(null);
  const [cwdError, setCwdError] = useState<string | null>(null);
  const [createdPaneId, setCreatedPaneId] = useState<string | null>(null);
  const [createdStarted, setCreatedStarted] = useState(false);
  const [createdKept, setCreatedKept] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const openings = useRef(0);
  const agentReads = useRef(latestRead());
  const [recentFolders, setRecentFolders] = useState(() => recentDirectories.read(machineId));
  const shownFolders = recentFolders.filter((path) => !passingFolder(path, worktrees));
  const firstFieldRef = useRef<HTMLButtonElement>(null);
  const promptField = useRef<HTMLTextAreaElement>(null);
  // one Start at a time, whatever the fields' disabled state has rendered yet: a double tap sends one create
  const guard = useRef(inFlightGuard());
  const cwdField = useRef<HTMLInputElement>(null);
  const showPathEnd = (): void => {
    const field = cwdField.current;
    if (field !== null) field.scrollLeft = field.scrollWidth;
  };
  useLayoutEffect(() => {
    if (open && document.activeElement !== cwdField.current) showPathEnd();
  }, [open, cwd]);
  const made = useRef(false);
  useEffect(() => { if (open) made.current = false; }, [open]);
  usePhoneSheetBack(() => { if (pending) return false; onClose(); }, open);
  usePhoneSheetBack(() => setBrowsing(false), open && browsing);
  usePhoneSheetBack(() => setAdding(false), open && adding && !watching);
  const defaultCwdRef = useRef(defaultCwd);
  defaultCwdRef.current = defaultCwd;
  const prefillRef = useRef(prefill);
  prefillRef.current = prefill;

  useLayoutEffect(() => {
    if (!open) return;
    const filled = prefillRef.current;
    const saved = readNewSessionDraft(draftKey);
    const nextCwd = filled?.cwd ?? (saved?.cwdEdited ? saved.cwd : null) ?? defaultCwdRef.current ?? "";
    cwdEdited.current = Boolean(filled?.cwd || saved?.cwdEdited);
    setCwd(nextCwd);
    setName(filled?.name ?? saved?.name ?? "");
    setUltracode(false);
    setPrompt(saved?.prompt ?? "");
    promptEdited.current = Boolean(saved?.prompt);
    const initialGitUrl = !tab && filled?.gitUrl ? filled.gitUrl : "";
    setSourceMode(initialGitUrl ? "git" : "folder");
    setGitInput(initialGitUrl);
    setGitResolved(null);
    setGitError(null);
    setGitResolving(false);
    setGitTargetDir("");
    setGitEditingDir(false);
    setGitPrAction("worktree");
    setPendingStep(null);
    setGroupPicked(false);
    setSkills(null);
    setError(null);
    setCwdError(null);
    setPending(false);
    setCreatedPaneId(null);
    setCreatedStarted(false);
    setCreatedKept(false);
    setBrowsing(false);
    setAdding(false);
    setRefreshing(false);
    setRecentFolders(recentDirectories.read(machineId));
    const remembered = rememberedAgent();
    const stored = filled?.agent ?? remembered;
    setAgentKind(stored);
    const preset = launchDefaults(stored, settings);
    setModel(preset.model);
    setEffort(preset.effort);
    modelEdited.current = false;
    effortEdited.current = false;
    const cachedKinds = peekAgentKinds(machineId);
    if (cachedKinds !== null) setAgents(cachedKinds);
    let cancelled = false;
    const latest = agentReads.current();
    void fetchAgentKindsCached(machineId, fetchAgentKinds, { force: true })
      .then((next) => {
        if (cancelled || !latest()) return;
        setAgents(next);
        if (stored && !next.some((agent) => agent.kind === stored)) {
          const kind = stored !== remembered && next.some((agent) => agent.kind === remembered) ? remembered : "";
          setAgentKind(kind);
          const can = launchCapabilities(kind);
          const fallback = launchDefaults(kind, settings);
          modelEdited.current = false;
          setModel(fallback.model);
          const picked = effortEdited.current && fallback.effort === "";
          effortEdited.current = picked;
          setEffort((current) => fallback.effort !== "" ? fallback.effort : picked && can.efforts.includes(current) ? current : "");
          if (!can.ultracode) setUltracode(false);
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled && latest()) setError(userErrorMessage(reason));
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const groupFolder = tab ? tab.cwd : cwd;
  const groupKey = groupNames.join("\n");
  useEffect(() => {
    if (open && !groupPicked) setGroup(folderAgentGroup(machineId, groupFolder, groupNames) ?? "");
  }, [open, groupPicked, machineId, groupFolder, groupKey]);

  useEffect(() => {
    if (!open) return;
    writeNewSessionDraft(draftKey, { cwd, cwdEdited: cwdEdited.current, name, prompt });
  }, [open, draftKey, cwd, name, prompt]);

  useEffect(() => {
    if (!open || !onDraft) return;
    const timer = window.setTimeout(() => onDraft({ cwd: cwd || null, name: name || null, agent: agentKind }), DRAFT_MS);
    return () => window.clearTimeout(timer);
  }, [open, onDraft, cwd, name, agentKind]);

  useLayoutEffect(() => { openings.current += 1; }, [open]);

  const wasAdding = useRef(false);
  useEffect(() => {
    if (adding) { wasAdding.current = true; return; }
    if (wasAdding.current && !refreshing) { wasAdding.current = false; firstFieldRef.current?.focus(); }
  }, [adding, refreshing]);

  const readingAgain = useRef<() => void>(() => undefined);
  useEffect(() => () => readingAgain.current(), []);
  useEffect(() => { readingAgain.current(); }, [open]);

  // this launch's permission mode: the agent's saved default until one is picked here, for this launch only
  const [permission, setPermission] = useState<string | null>(null);
  useEffect(() => { setPermission(null); }, [open, agentKind]);
  const modes = withPermission(settings, agentKind, permission);
  const permissions = permissionOptions(agentKind, t);
  const defaults = launchDefaults(agentKind, settings);
  useEffect(() => {
    if (!open) return;
    if (!modelEdited.current) setModel(defaults.model);
    if (!effortEdited.current) setEffort(defaults.effort);
  }, [open, agentKind, defaults.model, defaults.effort]);
  useEffect(() => {
    if (!open || tab || sourceMode !== "git") return;
    const raw = gitInput.trim();
    if (raw === "") {
      setGitResolving(false);
      setGitResolved(null);
      setGitError(null);
      return;
    }
    const controller = new AbortController();
    setGitResolving(true);
    setGitError(null);
    const timer = window.setTimeout(() => {
      void resolveGitTarget(raw, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          setGitResolved(res);
          setGitTargetDir(res.suggested_dir);
          setGitEditingDir(false);
          setGitResolving(false);
          setGitError(null);
          if (!promptEdited.current && res.draft_prompt) setPrompt(res.draft_prompt);
        })
        .catch((reason: unknown) => {
          if (controller.signal.aborted) return;
          setGitResolved(null);
          setGitResolving(false);
          const msg = reason instanceof ApiError && reason.detail ? reason.detail : userErrorMessage(reason).message;
          setGitError(msg);
        });
    }, 280);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, tab, sourceMode, gitInput, resolveGitTarget]);

  if (!open) {
    return (
      <UiDialog open={false} onClose={onClose} manageBack={false} finalFocus={() => !made.current}>
        {null}
      </UiDialog>
    );
  }

  const selectedAgent = agents.find((agent) => agent.kind === agentKind);
  const agentLabel = selectedAgent?.label ?? agentKind;
  const pendingLabel = pendingStep ?? (selectedAgent ? t("Starting {agent}… up to 60s", { agent: selectedAgent.label }) : t("Starting shell…"));
  const fieldsDisabled = pending || refreshing || createdPaneId !== null;
  const can = launchCapabilities(agentKind);
  const launched = dialogLaunch({ agent: agentKind, model, effort, ultracode, prompt: agentKind !== "" ? prompt : "" }, modes);
  const fault = "fault" in launched ? launched.fault : null;
  const launch = "fault" in launched ? null : launched;
  const suggestions = modelSuggestions(agentKind);
  const pickerHints = Object.fromEntries(agents.flatMap((agent) => {
    const takes = launchCapabilities(agent.kind);
    return takes.model && takes.efforts.length > 0 ? [[agent.kind, t("model, effort")]] : [];
  }));

  const pickAgent = (kind: string): void => {
    setAgentKind(kind);
    setSkills(null);
    const next = launchCapabilities(kind);
    let nextEffort = next.efforts.includes(effort) ? effort : "";
    if (kind !== agentKind) {
      const after = launchDefaults(kind, settings);
      modelEdited.current = false;
      setModel(after.model);
      if (after.effort !== "" || !effortEdited.current) { nextEffort = after.effort; effortEdited.current = false; }
    } else if (!next.model) setModel("");
    if (nextEffort === "") effortEdited.current = false;
    setEffort(nextEffort);
    if (!next.ultracode) setUltracode(false);
  };

  // Its installer may still be editing the shell profile the PC reads the PATH from: until then the
  // dialog says why and reads again, every READ_AGAIN_MS for about a minute (lib/latestRead.ts readAgainUntil)
  const addedAgent = (kind: string): void => {
    const opening = openings.current;
    setAdding(false);
    setRefreshing(true);
    invalidateAgentKinds(machineId);
    readingAgain.current();
    readingAgain.current = readAgainUntil(() => { agentReads.current(); return fetchAgentKindsCached(machineId, fetchAgentKinds, { force: true }); }, {
      every: READ_AGAIN_MS,
      times: READ_AGAIN_TIMES,
      later: (run, ms) => { const timer = window.setTimeout(run, ms); return () => window.clearTimeout(timer); },
      apply: (outcome, last) => {
        if (openings.current !== opening) return true;
        if (outcome.kind === "answer") {
          setAgents(outcome.value);
          if (outcome.value.some((agent) => agent.kind === kind)) { pickAgent(kind); setError(null); setRefreshing(false); return true; }
        }
        if (!last) { setError({ message: t("It is installed. Waiting for this PC to offer it here…"), detail: null }); return false; }
        if (outcome.kind === "failed") setError(userErrorMessage(outcome.reason));
        else setError({ message: t("It is installed, but this PC does not offer it here yet. Restart Ovis on the PC, or start it in a terminal tab."), detail: null });
        setRefreshing(false);
        return true;
      },
    });
  };

  const insertSkill = (skill: SlashCommand): void => {
    const field = promptField.current;
    const at = field !== null && document.activeElement === field ? field.selectionEnd : prompt.length;
    const next = insertToken(prompt, at, skillToken(skill));
    // committed now and the caret placed in the same task, as the composer's completions are: a
    // placement deferred to the next frame would land behind a key typed right after the tap
    flushSync(() => setPrompt(next.text));
    const box = promptField.current;
    if (box === null) return;
    box.focus();
    box.setSelectionRange(next.caret, next.caret);
  };

  const startWorkspace = async (directory: string): Promise<void> => {
    if (pending || refreshing || guard.current.busy()) return;
    if (createdPaneId !== null) { onCreated(createdPaneId, createdStarted, createdKept); return; }
    if (launch === null) return;
    setPending(true);
    setError(null);
    setCwdError(null);
    // a tab keeps the workspace's folder, which the dialog shows and does not ask for. The first message of an
    // agent whose command line does not take it rides on this request: the bridge queues it for the agent's first
    // ready turn and types it through this page's connection, so this page never types it itself
    const request = createRequest({ tab, directory, name }, launch, machineSessions?.peek(machineId)?.connection ?? null);
    const started = startNewSession(guard.current, request, async (body) => {
      rememberAgent(agentKind);
      return tab ? await createTab({ ...body, workspace_id: tab.workspaceId }) : await createWorkspace(body);
    });
    if (started === null) { setPending(false); return; }
    const ahead = agentKind === "" ? catchTypeAhead() : null;
    try {
      const result = await started;
      const startedAgent = agentKind && result.agent_started !== false ? agentKind : null;
      if (ahead === null) {
        if (tab) {
          optimisticRoster.injectProvisionalTab(machineId, {
            workspaceId: tab.workspaceId,
            paneId: result.pane_id,
            tabId: (result as { tab_id?: string }).tab_id,
            label: name.trim() || null,
            cwd: tab.cwd,
            agent: startedAgent,
          });
        } else {
          optimisticRoster.injectProvisionalWorkspace(machineId, {
            workspaceId: result.workspace_id,
            paneId: result.pane_id,
            tabId: (result as { tab_id?: string }).tab_id,
            label: name.trim() || directoryBasename(directory.trim()) || result.workspace_id,
            cwd: directory.trim() || null,
            agent: startedAgent,
          });
        }
      }
      if (groupNames.length > 0) {
        const picked = groupNames.includes(group) ? group : null;
        rememberFolderAgentGroup(machineId, tab ? tab.cwd : directory, picked);
        // No group clears a group the pane's id still had from a pane gone before it (herdr reuses ids)
        const held = loadSettings().agentGroupOf;
        const kept = groupKept?.(held);
        const next = assignAgentGroup(held, sidebarPinKey(machineId, result.pane_id), picked, kept === undefined ? undefined : (key) => kept.has(key));
        if (next !== null && JSON.stringify(next) !== JSON.stringify(held)) updateSettings({ agentGroupOf: next });
      }
      if (agentKind && !result.agent_started && result.error?.message) {
        ahead?.drop();
        setPending(false);
        writeNewSessionDraft(draftKey, null);
        setError({ message: t("The workspace opened, but {agent} did not start. Check that it is installed on the PC, then open it again.", { agent: agentLabel }), detail: result.error.message });
        setCreatedPaneId(result.pane_id);
        return;
      }
      if (!tab && (!agentKind || result.agent_started)) {
        setRecentFolders(recentDirectories.remember(machineId, [directory.trim()], true));
      }
      const outcome = firstMessageOutcome(request, result);
      if (outcome.kind === "not_queued") {
        composerDrafts.set(`ovis:composer-draft:${paneStorageId(machineId, result.pane_id)}`, request.first_message!, "replace");
        writeNewSessionDraft(draftKey, null);
        setPending(false);
        setError({
          message: outcome.error
            ? t("{agent} started, but its first message was not queued. It is in the new tab's message box: open the tab and send it.", { agent: agentLabel })
            : t("{agent} started, but this PC's bridge does not take a first message yet. It is in the new tab's message box: open the tab and send it.", { agent: agentLabel }),
          detail: outcome.error?.message ?? null,
        });
        setCreatedPaneId(result.pane_id);
        setCreatedStarted(true);
        setCreatedKept(true);
        return;
      }
      if (settings.autoTabNames && agentKind !== "" && result.agent_started) learnTabLabel(machineId, result.pane_id, prompt);
      const messageWaits = outcome.kind === "queued";
      writeNewSessionDraft(draftKey, null);
      setPending(false);
      ahead?.handTo(machineId, result.pane_id);
      made.current = true;
      onCreated(result.pane_id, agentKind !== "" && result.agent_started !== false, messageWaits);
    } catch (reason: unknown) {
      ahead?.drop();
      setPending(false);
      if (reason instanceof ApiError && reason.code === "invalid_cwd" && tab) setError({ message: t("Directory not found"), detail: null });
      else if (reason instanceof ApiError && reason.code === "invalid_cwd") {
        setCwdError(t("Directory not found"));
        cwdField.current?.focus();
      } else setError(userErrorMessage(reason));
    }
  };

  const cancelDialog = (): void => {
    writeNewSessionDraft(draftKey, null);
    onClose();
  };

  const startFromGit = async (): Promise<void> => {
    if (pending || refreshing || guard.current.busy()) return;
    if (createdPaneId !== null) { onCreated(createdPaneId, createdStarted, createdKept); return; }
    if (launch === null || gitResolved === null || gitResolving) return;
    setPending(true);
    setError(null);
    setCwdError(null);
    const res = gitResolved;
    const connection = machineSessions?.peek(machineId)?.connection ?? null;
    const ahead = agentKind === "" ? catchTypeAhead() : null;
    try {
      rememberAgent(agentKind);
      const baseReq = createRequest({ tab: null, directory: res.existing?.cwd ?? gitTargetDir.trim(), name }, launch, connection);

      if (res.kind === "pr" && gitPrAction === "ask" && res.existing) {
        setPendingStep(t("Opening read-only session…"));
        const created = await createWorkspace({
          ...baseReq,
          cwd: res.existing.cwd,
          label: name.trim() || `${res.repo_name} #${res.number}`,
        });
        setPending(false);
        setPendingStep(null);
        writeNewSessionDraft(draftKey, null);
        ahead?.handTo(machineId, created.pane_id);
        made.current = true;
        onCreated(created.pane_id, agentKind !== "" && created.agent_started !== false, firstMessageOutcome(baseReq, created).kind === "queued");
        return;
      }

      if (res.existing && (res.kind === "pr" || res.kind === "issue") && res.branch && !res.cli_warning) {
        setPendingStep(res.fetch_ref ? t("Fetching {ref} and creating worktree…", { ref: res.branch }) : t("Creating worktree {branch}…", { branch: res.branch }));
        const wt = await createWorktree({
          workspace_id: res.existing.workspace_id,
          branch: res.branch,
          ...(res.fetch_ref ? { fetch_ref: res.fetch_ref } : {}),
          ...(name.trim() ? { label: name.trim() } : {}),
          ...(baseReq.agent ? { agent: baseReq.agent } : {}),
          ...(baseReq.first_message ? { first_message: baseReq.first_message, ...(baseReq.first_message_connection ? { first_message_connection: baseReq.first_message_connection } : {}) } : {}),
        });
        setPending(false);
        setPendingStep(null);
        writeNewSessionDraft(draftKey, null);
        ahead?.handTo(machineId, wt.pane_id);
        made.current = true;
        const queued = Boolean(baseReq.first_message && wt.first_message && "id" in wt.first_message);
        onCreated(wt.pane_id, agentKind !== "" && wt.agent_started !== false, queued);
        return;
      }

      let targetPath = res.existing?.cwd ?? gitTargetDir.trim();
      if (!res.existing) {
        setPendingStep(t("Cloning {repo} on {pc}…", { repo: res.repo, pc: pcTitle }));
        const cloned = await cloneRepository({
          clone_url: res.clone_url,
          ssh_url: res.ssh_url,
          target_dir: gitTargetDir.trim() || res.suggested_dir,
        });
        targetPath = cloned.path;
      }

      if ((res.kind === "pr" || res.kind === "issue") && res.branch && !res.cli_warning && !res.existing) {
        setPendingStep(t("Opening repository and creating worktree {branch}…", { branch: res.branch }));
        const baseWs = await createWorkspace({ cwd: targetPath, label: res.repo_name });
        const wt = await createWorktree({
          workspace_id: baseWs.workspace_id,
          branch: res.branch,
          ...(res.fetch_ref ? { fetch_ref: res.fetch_ref } : {}),
          ...(name.trim() ? { label: name.trim() } : {}),
          ...(baseReq.agent ? { agent: baseReq.agent } : {}),
          ...(baseReq.first_message ? { first_message: baseReq.first_message, ...(baseReq.first_message_connection ? { first_message_connection: baseReq.first_message_connection } : {}) } : {}),
        });
        setRecentFolders(recentDirectories.remember(machineId, [targetPath], true));
        setPending(false);
        setPendingStep(null);
        writeNewSessionDraft(draftKey, null);
        ahead?.handTo(machineId, wt.pane_id);
        made.current = true;
        const queued = Boolean(baseReq.first_message && wt.first_message && "id" in wt.first_message);
        onCreated(wt.pane_id, agentKind !== "" && wt.agent_started !== false, queued);
        return;
      }

      setPendingStep(selectedAgent ? t("Starting {agent}…", { agent: selectedAgent.label }) : t("Starting shell…"));
      const created = await createWorkspace({
        ...baseReq,
        cwd: targetPath,
      });
      setRecentFolders(recentDirectories.remember(machineId, [targetPath], true));
      setPending(false);
      setPendingStep(null);
      writeNewSessionDraft(draftKey, null);
      ahead?.handTo(machineId, created.pane_id);
      made.current = true;
      onCreated(created.pane_id, agentKind !== "" && created.agent_started !== false, firstMessageOutcome(baseReq, created).kind === "queued");
    } catch (reason: unknown) {
      ahead?.drop();
      setPending(false);
      setPendingStep(null);
      setError(userErrorMessage(reason));
    }
  };

  const updateCwd = (nextCwd: string): void => {
    const trimmed = nextCwd.trim();
    if (!tab && /^(?:https?:\/\/|git@)/i.test(trimmed)) {
      setSourceMode("git");
      setBrowsing(false);
      setGitInput(trimmed);
      setCwdError(null);
      return;
    }
    cwdEdited.current = true;
    setCwd(nextCwd);
    setCwdError(null);
  };

  const promptHint = launch?.prompt?.via === "positional" || (prompt.trim() === "" && can.positionalPrompt)
    ? t("Sent to {agent} as it starts.", { agent: agentLabel })
    : t("Queued for {agent}'s first turn: sent once it is ready, shown as a pending message until then.", { agent: agentLabel });

  const pcTitle = machineName ?? machineId;
  const dialogTitle = adding && !watching
    ? t("Install an agent · {name}", { name: pcTitle })
    : tab
      ? `${t("New tab")} · ${tab.workspaceLabel}`
      : `${t("New workspace")} · ${pcTitle}`;
  const tabFolder = tab ? (tab.cwd ?? tab.workspaceLabel) : "";

  return (
    <UiDialog
      open={open}
      onClose={onClose}
      busy={pending}
      manageBack={false}
      initialFocus={firstFieldRef}
      finalFocus={() => !made.current}
      scrimClassName="new-session-scrim"
      className="new-session-modal w-[min(100%,calc(var(--sidebar-w)+var(--content-w)/4))] max-[640px]:w-full"
      aria-labelledby="new-session-title"
      tabIndex={-1}
      render={<form onSubmit={(event) => { event.preventDefault(); void (!tab && sourceMode === "git" ? startFromGit() : startWorkspace(cwd)); }} />}
    >
      <UiDialogHeader>
        <UiDialogTitle id="new-session-title" title={dialogTitle}>{dialogTitle}</UiDialogTitle>
        <button type="button" className="icon-button" aria-label={t("Close dialog")} title={t("Close dialog")} disabled={pending} onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </UiDialogHeader>
      {adding && !watching ? <UiDialogBody className="pb-2">
        <AddAgentPanel onReady={addedAgent} onOpenTerminal={(paneId) => { if (onOpenPane) onOpenPane(paneId); else onClose(); }} onBack={() => setAdding(false)} />
      </UiDialogBody> : <><UiDialogBody className="pb-2">
        <div className="field">
          <span className="field-label" id="new-session-agent">{t("Agent")}</span>
          <AgentPicker ref={firstFieldRef} agents={agents} value={agentKind} disabled={fieldsDisabled} labelledBy="new-session-agent" hints={pickerHints} addAgent={watching ? undefined : { label: t("Add another agent…"), onSelect: () => setAdding(true) }} onChange={pickAgent} />
        </div>
        {tab ? (
          <div className="field">
            <span className="field-label">{t("Directory")}</span>
            <div className="new-session-folder flex min-h-[var(--control-h)] items-center gap-2 rounded-md border border-dashed border-border px-3 text-sm text-text-dim" title={tabFolder}>
              <FolderOpen className="h-4 w-4 flex-none" aria-hidden="true" />
              <span className="min-w-0 overflow-x-auto text-left font-mono text-ellipsis whitespace-nowrap text-text select-text [direction:rtl] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" title={tabFolder}><span dir="ltr">{tabFolder}</span></span>
            </div>
          </div>
        ) : (
          <div className="field">
            <div className="mb-1.5 grid grid-cols-2 gap-1 rounded-lg border border-border bg-bg p-0.5" role="tablist" aria-label={t("Workspace source")}>
              <button
                type="button"
                role="tab"
                aria-selected={sourceMode === "folder"}
                disabled={fieldsDisabled}
                className={cn(
                  "inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-md border-0 px-2.5 text-xs font-medium cursor-pointer transition-colors",
                  sourceMode === "folder" ? "bg-elevated text-text-strong shadow-xs" : "bg-transparent text-text-dim hover:text-text",
                )}
                onClick={() => setSourceMode("folder")}
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                {t("Folder on PC")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sourceMode === "git"}
                disabled={fieldsDisabled}
                className={cn(
                  "inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-md border-0 px-2.5 text-xs font-medium cursor-pointer transition-colors",
                  sourceMode === "git" ? "bg-elevated text-text-strong shadow-xs" : "bg-transparent text-text-dim hover:text-text",
                )}
                onClick={() => { setSourceMode("git"); setBrowsing(false); window.setTimeout(() => gitFieldRef.current?.focus(), 0); }}
              >
                <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                {t("Git / Issue / PR")}
              </button>
            </div>

            {sourceMode === "folder" ? (
              <>
                <label className="field-label" htmlFor="new-session-cwd">{t("Directory")}</label>
                <div className="new-session-cwd flex gap-2">
                  <input
                    ref={cwdField}
                    id="new-session-cwd"
                    className="input min-w-0 flex-auto font-mono"
                    value={cwd}
                    placeholder="~/projects/app"
                    disabled={fieldsDisabled}
                    autoComplete="off"
                    aria-invalid={cwdError !== null || undefined}
                    aria-describedby="new-session-cwd-hint"
                    onChange={(event) => updateCwd(event.target.value)}
                    onBlur={showPathEnd}
                  />
                  <button type="button" className="btn flex-none" aria-expanded={browsing} disabled={fieldsDisabled} onClick={() => setBrowsing((open) => !open)}>
                    <FolderOpen aria-hidden="true" />
                    {t("Browse")}
                  </button>
                </div>
                {browsing && <DirectoryBrowser start={cwd} onPick={(picked) => { updateCwd(picked); setBrowsing(false); }} onFolder={(path, home) => updateCwd(homeRelative(path, home))} />}
                <span id="new-session-cwd-hint" className={cn("field-hint", cwdError !== null && "new-session-error m-0 mb-3 text-status-blocked [overflow-wrap:anywhere]")} role={cwdError !== null ? "alert" : undefined}>
                  {cwdError ?? t("absolute path or ~/… (or paste a GitHub / GitLab URL)")}
                </span>
              </>
            ) : (
              <>
                <label className="field-label" htmlFor="new-session-git-url">{t("Repository, issue, or PR URL")}</label>
                <input
                  ref={gitFieldRef}
                  id="new-session-git-url"
                  className="input min-w-0 font-mono"
                  value={gitInput}
                  placeholder="owner/repo or https://github.com/owner/repo/pull/123"
                  disabled={fieldsDisabled}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  aria-invalid={gitError !== null || undefined}
                  aria-describedby="new-session-git-hint"
                  onChange={(event) => setGitInput(event.target.value)}
                />
                <span id="new-session-git-hint" className={cn("field-hint", gitError !== null && "text-status-blocked")} role={gitError !== null ? "alert" : undefined}>
                  {gitResolving
                    ? t("Inspecting on {pc}…", { pc: pcTitle })
                    : gitError ?? t("Uses {pc}'s existing git, gh, or glab sign-in. No token is stored in Ovis.", { pc: pcTitle })}
                </span>

                {gitResolved && (
                  <div className="mt-2 flex flex-col gap-2 rounded-lg border border-border bg-elevated p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-text-dim">
                        {gitResolved.host_name} · {gitResolved.kind === "repo" ? t("Repository") : gitResolved.kind === "issue" ? `Issue #${gitResolved.number}` : `${gitResolved.host === "gitlab" ? "MR !" : "PR #"}${gitResolved.number}`}
                      </span>
                      {gitResolved.checks_summary ? (
                        <span className={cn(
                          "rounded-full px-2 py-0.5 font-medium",
                          gitResolved.checks_state === "fail" ? "bg-status-blocked-tint text-status-blocked"
                            : gitResolved.checks_state === "pending" ? "bg-status-working-tint text-status-working"
                              : "bg-status-done-tint text-status-done",
                        )}>
                          {gitResolved.checks_summary}
                        </span>
                      ) : (
                        <span className={cn(
                          "rounded-full px-2 py-0.5 font-medium",
                          gitResolved.existing ? "bg-status-done-tint text-status-done" : "bg-status-working-tint text-status-working",
                        )}>
                          {gitResolved.existing ? t("Already on PC") : t("Will clone")}
                        </span>
                      )}
                    </div>

                    <div className="text-sm font-semibold text-text-strong">
                      {gitResolved.title ?? gitResolved.repo}
                    </div>

                    {gitResolved.branch && (
                      <div className="font-mono text-text-dim">
                        {gitResolved.base_branch ? `${gitResolved.base_branch} ← ${gitResolved.branch}` : gitResolved.branch}
                        {gitResolved.author ? ` · @${gitResolved.author}` : ""}
                      </div>
                    )}

                    {gitResolved.cli_warning && (
                      <div className="rounded-md border border-accent/35 bg-accent-tint p-2 text-text-strong leading-relaxed" role="status">
                        {gitResolved.cli_warning.message}
                      </div>
                    )}

                    {gitResolved.kind === "pr" && !gitResolved.cli_warning && gitResolved.existing && (
                      <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                        <button
                          type="button"
                          disabled={fieldsDisabled}
                          className={cn(
                            "flex flex-col items-start rounded-md border p-2 text-left cursor-pointer transition-colors",
                            gitPrAction === "worktree" ? "border-accent bg-accent-tint" : "border-border bg-panel hover:bg-hover",
                          )}
                          onClick={() => setGitPrAction("worktree")}
                        >
                          <span className="font-semibold text-text-strong">{t("Work on PR")}</span>
                          <span className="text-[11px] text-text-dim">{t("Checkout in worktree")}</span>
                        </button>
                        <button
                          type="button"
                          disabled={fieldsDisabled}
                          className={cn(
                            "flex flex-col items-start rounded-md border p-2 text-left cursor-pointer transition-colors",
                            gitPrAction === "ask" ? "border-accent bg-accent-tint" : "border-border bg-panel hover:bg-hover",
                          )}
                          onClick={() => setGitPrAction("ask")}
                        >
                          <span className="font-semibold text-text-strong">{t("Just ask")}</span>
                          <span className="text-[11px] text-text-dim">{t("No checkout")}</span>
                        </button>
                      </div>
                    )}

                    <div className="border-t border-border pt-2">
                      {gitResolved.existing ? (
                        <div className="text-status-done">
                          {gitResolved.kind === "repo"
                            ? t("Already cloned at {path} — opens directly.", { path: gitResolved.existing.cwd })
                            : gitPrAction === "ask" && gitResolved.kind === "pr"
                              ? t("Opens on {path} without touching branches.", { path: gitResolved.existing.cwd })
                              : t("Already on {pc} — opens a worktree under {label}.", { pc: pcTitle, label: gitResolved.existing.label })}
                        </div>
                      ) : (
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-mono text-text-strong" title={gitTargetDir}>
                              {t("Clone into")} {gitTargetDir || gitResolved.suggested_dir}
                            </span>
                            <button
                              type="button"
                              className="border-0 bg-transparent p-0 text-xs font-medium text-accent cursor-pointer hover:underline"
                              disabled={fieldsDisabled}
                              onClick={() => setGitEditingDir((v) => !v)}
                            >
                              {gitEditingDir ? t("Done") : t("Change")}
                            </button>
                          </div>
                          {gitEditingDir && (
                            <input
                              className="input font-mono text-xs"
                              value={gitTargetDir}
                              disabled={fieldsDisabled}
                              onChange={(event) => setGitTargetDir(event.target.value)}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {!tab && sourceMode === "folder" && shownFolders.length > 0 && <div className="field new-session-recents">
          <span className="field-label" id="new-session-recents">{t("Recent folders")}</span>
          <RecentFolderChips folders={shownFolders} disabled={fieldsDisabled} labelledBy="new-session-recents" basename={directoryBasename}
            onPick={(path) => { updateCwd(path); setBrowsing(false); }} />
        </div>}
        <label className="field">
          <span className="field-label">{t(tab ? "Tab name (optional)" : "Optional workspace label")}</span>
          <input
            className="input"
            value={name}
            maxLength={MAX_LABEL_CHARS}
            disabled={fieldsDisabled}
            autoComplete="off"
            placeholder={tab ? String(tab.number) : directoryBasename(cwd)}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {groupNames.length > 0 && <div className="field">
          <label className="field-label" htmlFor="new-session-group">{t("Group")}</label>
          <select id="new-session-group" className="select" value={group} disabled={fieldsDisabled} onChange={(event) => { setGroup(event.target.value); setGroupPicked(true); }}>
            <option value="">{t("No group")}</option>
            {groupNames.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
          <span className="field-hint">{t("Where the Agents list shows it")}</span>
        </div>}
        {permissions !== null && <div className="field">
          <label className="field-label" htmlFor="new-session-permission">{t("Permissions")}</label>
          <select id="new-session-permission" className="select" value={savedPermission(modes, agentKind)} disabled={fieldsDisabled} onChange={(event) => setPermission(event.target.value)}>
            {permissions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          <span className="field-hint">{t("This launch only")}</span>
        </div>}
        {(can.model || can.efforts.length > 0) && <div className="new-session-launch grid grid-cols-[repeat(auto-fit,minmax(min(9rem,calc((100%-var(--space-3))/2)),1fr))] gap-x-3">
          {can.model && <div className="field min-w-0">
            <label className="field-label" htmlFor="new-session-model">{t("Model")}</label>
            <input
              id="new-session-model"
              className="input w-full min-w-0"
              value={model}
              list={suggestions.length > 0 ? "new-session-models" : undefined}
              disabled={fieldsDisabled}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder={t("Agent default")}
              aria-invalid={fault === "model" || undefined}
              aria-describedby="new-session-model-hint"
              onChange={(event) => { modelEdited.current = true; setModel(event.target.value); }}
            />
            {suggestions.length > 0 && <datalist id="new-session-models">{suggestions.map((alias) => <option key={alias} value={alias} />)}</datalist>}
            <span id="new-session-model-hint" className={cn("field-hint", fault === "model" && "new-session-error m-0 mb-3 text-status-blocked [overflow-wrap:anywhere]")} role={fault === "model" ? "alert" : undefined}>
              {fault === "model" ? t("One model name, without spaces.") : t("Empty: the agent's own model.")}
            </span>
          </div>}
          {can.efforts.length > 0 && <div className="field min-w-0">
            <label className="field-label" htmlFor="new-session-effort">{t("Effort")}</label>
            <select id="new-session-effort" className="select w-full min-w-0" value={effort} disabled={fieldsDisabled} aria-describedby="new-session-effort-hint" onChange={(event) => { effortEdited.current = true; setEffort(event.target.value); }}>
              <option value="">{t("Agent default")}</option>
              {can.efforts.map((level) => <option key={level} value={level}>{level}</option>)}
            </select>
            {/* dsh-tui keeps the level in its own file for every later session (apps/host/panes/agent-launch.ts) */}
            <span id="new-session-effort-hint" className="field-hint">{agentKind === "dsh-tui" ? t("Saved as dsh-tui's default for every later session, outside Ovis too. A default set in dsh-tui's /settings wins over it.") : t("Levels depend on the model.")}</span>
          </div>}
        </div>}
        {can.ultracode && <div className="new-session-ultracode relative mb-4 flex min-w-0 items-center gap-2 [&_.settings-toggle]:-ms-1 [&_.settings-toggle]:flex-none" title={t("Dynamic workflows at any effort level. Needs Claude Code 2.1.284 or later.")}>
          <Toggle id="new-session-ultracode" checked={ultracode} label={t("Ultracode")} disabled={fieldsDisabled} describedBy="new-session-ultracode-hint" onChange={setUltracode} />
          <label className={cn("new-session-ultracode-label flex-none text-sm", fieldsDisabled ? "cursor-default text-text-dim" : "cursor-pointer text-text")} htmlFor="new-session-ultracode">{t("Ultracode")}</label>
          <span className="new-session-ultracode-note min-w-0 truncate text-xs text-text-dim" aria-hidden="true">{t("Claude Code 2.1.284 or later")}</span>
          <span id="new-session-ultracode-hint" className="visually-hidden">{t("Dynamic workflows at any effort level. Needs Claude Code 2.1.284 or later.")}</span>
        </div>}
        {agentKind !== "" && <div className="field">
          <label className="field-label" htmlFor="new-session-prompt">{t("First message")}</label>
          <textarea
            ref={promptField}
            id="new-session-prompt"
            className="input new-session-prompt h-auto min-h-[calc(var(--control-h)*2.5)] resize-y px-3 py-2 leading-[var(--lh-base)]"
            value={prompt}
            rows={3}
            maxLength={MAX_COMPOSER_CHARS}
            disabled={fieldsDisabled}
            placeholder={t("Optional")}
            aria-describedby="new-session-prompt-hint"
            onChange={(event) => { promptEdited.current = true; setPrompt(event.target.value); }}
          />
          <span id="new-session-prompt-hint" className="field-hint">{promptHint}</span>
          {skills !== null && (skills.rows.length > 0 || skills.note !== null) && <div className="new-session-skills-field mt-2 flex flex-col gap-1">
            <span className="field-label" id="new-session-skills">{t("Skills")}</span>
            {skills.rows.length > 0 && <div className="new-session-skills -m-1 flex max-h-[calc(var(--control-h)*3+var(--space-2)*2)] flex-wrap gap-2 overflow-y-auto p-1" role="group" aria-labelledby="new-session-skills">
              {skills.rows.map((skill) => (
                <button
                  type="button"
                  key={skillToken(skill)}
                  className="btn new-session-skill-chip max-w-full truncate rounded-pill font-mono text-sm"
                  disabled={fieldsDisabled}
                  title={skill.description}
                  aria-label={t("Add {skill} to the message", { skill: skillToken(skill) })}
                  onClick={() => insertSkill(skill)}
                >
                  {skillToken(skill)}
                </button>
              ))}
            </div>}
            {skills.note !== null && <span className="field-hint">{skills.note}</span>}
          </div>}
          {skills !== null && skills.rows.length === 0 && skills.note === null && <span className="field-hint">{t("No skills for {agent} in this folder.", { agent: agentLabel })}</span>}
        </div>}
        <p className="new-session-note m-0 mb-2 min-h-[calc(var(--fs-sm)*var(--lh-base))] text-sm leading-[var(--lh-base)] text-text-dim" role="status" aria-live="polite">{pending ? pendingLabel : null}</p>
        {error && <p className="field-hint new-session-error m-0 mb-3 text-status-blocked [overflow-wrap:anywhere]" role="alert">{error.message}{error.detail !== null && <><br /><code>{error.detail}</code></>}</p>}
      </UiDialogBody>
      <UiDialogFooter>
        <button type="button" className="btn btn-ghost" disabled={pending} onClick={cancelDialog}>{t("Cancel")}</button>
        <button type="submit" className="btn btn-primary new-session-submit min-w-[5.5rem]" disabled={pending || refreshing || fault !== null || (!tab && sourceMode === "git" && (gitResolving || gitResolved === null || gitError !== null))}>
          {t(pending
            ? "Starting…"
            : createdPaneId !== null
              ? "Open"
              : !tab && sourceMode === "git" && gitResolved
                ? gitResolved.kind === "repo"
                  ? (gitResolved.existing ? "Open workspace" : "Clone & Start")
                  : gitResolved.kind === "pr"
                    ? (gitPrAction === "ask" && gitResolved.existing ? "Ask agent" : gitResolved.existing ? "Open in worktree" : "Clone & checkout")
                    : (gitResolved.existing ? "Create worktree & Start" : "Clone & Start")
                : "Start")}
        </button>
      </UiDialogFooter></>}
    </UiDialog>
  );
}
