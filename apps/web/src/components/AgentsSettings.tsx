import { Fragment, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpDown, BookOpen, CalendarClock, Check, ChevronDown, ChevronRight, ChevronUp, Compass, Eye, EyeOff, Gauge, History, KeyRound, Monitor, Network, Plus, RotateCw, Shield, ShieldCheck, SquareTerminal, Users } from "lucide-react";

import type { AgentCatalogRow } from "../../../../packages/protocol/agent-catalog.ts";
import type { AgentSkill, AgentSkillsChange, AgentSkillsResponse } from "../../../../packages/protocol/agent-skills.ts";
import type { AgentModelChoice, AgentModelsMissing } from "../../../../packages/protocol/agent-models.ts";
import type { AgentIntegration, CLIProxyStatus, ProviderUsage, UsageProviderId } from "../../../../packages/protocol/protocol.ts";
import type { UsageLoginRequest } from "../../../../packages/protocol/usage-login.ts";

type FollowedSignIn = Extract<UsageLoginRequest, { provider: "claude" | "codex" }>;
import { agentsPage, signInState, type AgentsPageRow } from "../lib/agentsPage.ts";
import { CLAUDE_LAUNCH_MODES, CODEX_LAUNCH_MODES, claudeModeName, codexModeName, launchChoiceFault, modelDraftAfterSync, modelSuggestions, type ClaudeLaunchMode, type CodexLaunchMode } from "../lib/agentLaunchMode.ts";
import { ApiError } from "@ovis/sdk/host";
import { changeAgentSkills, cliProxyRequest, fetchAgentCatalog, fetchAgentSkills } from "../lib/api.ts";
import { copyText } from "../lib/clipboard.ts";
import { useT } from "../lib/i18n.ts";
import { loadIntegrations, outcomeFor, type IntegrationsResult } from "../lib/integrations.ts";
import { lastSeen } from "../lib/lastSeen.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { useSettings } from "../lib/settings.ts";
import { openSetupGuide } from "../lib/setupGuide.ts";
import { ALL_USAGE_MACHINES, canonicalUsageSourceValue, canSignInAgain, eligibleUsageRemotes, glanceWindow, isHubAccount, isSignIn, meterText, moveInOrder, orderProviders, PROVIDER_MARK, PROVIDER_NAME, recordedBy, recordedNote, refreshUsageStore, resolveUsageSource, startedOver, usageName, useStatuslineSwitch, useUsage, useUsagePc, windowLabel, type ShownUsage, type UsageMachine } from "../lib/usage.ts";
import { userErrorMessage, type UserError } from "../lib/userError.ts";
import { AgentMark } from "./AgentMark.tsx";
import { AgentTile } from "./AgentTile.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Segmented, SettingsBare, SettingsGroup, SettingsQuery, SettingsRow, SettingsSelect, Toggle } from "./SettingsControls.tsx";
import { UsageAccountDialog } from "./UsageAccountDialog.tsx";
import { UsageSignInAgain } from "./UsageLocalLogin.tsx";
import { UsageSignInDialog } from "./UsageSignInDialog.tsx";
import { UsageRemoveAccount, UsageRemovedAccounts } from "./UsageRemoveAccount.tsx";
import "./AgentsSettings.css";

type Translate = ReturnType<typeof useT>;

export interface AgentsSettingsProps {
  /** a watching device reads the page, but installs, signs in and adds nothing */
  watching: boolean;
  onLocalLogin: (paneId: string) => void;
  onOpenPane: (machineId: string, paneId: string) => void;
  onOpenGuide: () => void;
  /** `accounts`: only the plan accounts no listed agent signs in to, with the hub (Settings → Usage); else the agents */
  view?: "agents" | "accounts";
}

/** the model picker's last choice, a name typed in the box instead: a model name holds no space, so none is this */
const OTHER_MODEL = " other";

/**
 * One agent's launch defaults on one row, as Settings → Models lists them: the model a new agent starts with and its
 * effort. New workspace and New tab fill them in, still changeable there; empty leaves them to the agent.
 */
export function LaunchDefaultRow({ agent, name, mark, model, effort, efforts, onModel, onEffort, onReset }: { agent: string; name: string; mark: ReactNode; model: string; effort: string; efforts: readonly string[]; onModel: (model: string) => void; onEffort: (effort: string) => void; onReset: () => void }) {
  const t = useT();
  const { fetchAgentModels } = useMachineApi();
  const [draft, setDraft] = useState(model);
  useEffect(() => { setDraft((current) => modelDraftAfterSync(agent, current, model)); }, [agent, model]);
  // the models the agent itself lists (GET /api/agents/models), those a launch takes; else the names it is known to
  // take (Claude's aliases); null while unread or where there are none, and the box stays
  const [listed, setListed] = useState<readonly AgentModelChoice[] | null>(null);
  // why the agent lists none, where the user can change it: said in one line under the row's name
  const [missing, setMissing] = useState<AgentModelsMissing | null>(null);
  // a search draws every page at once: asking starts the agent on the PC, so a row asks only when its page is open
  const searching = useContext(SettingsQuery).length > 0;
  useEffect(() => {
    if (searching) return;
    const abort = new AbortController();
    const known = modelSuggestions(agent).map((id) => ({ id, label: id }));
    setListed(null);
    setMissing(null);
    const take = (models: readonly AgentModelChoice[], why: AgentModelsMissing | null = null): void => {
      const usable = models.filter((choice) => launchChoiceFault(agent, { model: choice.id }) === null);
      if (abort.signal.aborted) return;
      setListed(usable.length > 0 ? usable : known.length > 0 ? known : null);
      setMissing(why);
    };
    fetchAgentModels(agent, abort.signal).then((answer) => typeof answer === "string" ? take([], answer) : take(answer?.models ?? []), () => take([]));
    return () => abort.abort();
  }, [agent, fetchAgentModels, searching]);
  // once the box is typed in, it stays a box: a list that arrives late does not take the field from under the typing
  const [typing, setTyping] = useState(false);
  // picking Other model swaps the select for the box: the keyboard goes with it, as it does not when a row first loads
  const box = useRef<HTMLInputElement>(null);
  const [toBox, setToBox] = useState(false);
  useEffect(() => { if (toBox) { box.current?.focus(); setToBox(false); } }, [toBox]);
  const picking = listed !== null && !typing && (model === "" || listed.some((choice) => choice.id === model));
  const invalid = launchChoiceFault(agent, { model: draft }) === "model";
  const suggestions = listed?.map((choice) => choice.id) ?? modelSuggestions(agent);
  const modelId = `settings-${agent}-launch-model`;
  return (
    <SettingsRow mark={mark} label={name} keywords={[t("Model"), ...(efforts.length > 0 ? [t("Effort")] : [])].join(" ")} htmlFor={modelId} wide resetAlso={{ changed: model !== "" || effort !== "" || draft !== "", restore: () => { setDraft(""); onReset(); } }}
      condition={invalid ? <span id={`${modelId}-error`} className="settings-condition" role="alert">{t("One model name, without spaces.")}</span>
        : missing !== null ? <span className="settings-condition models-missing text-text-dim">{missing === "not_installed" ? t("Not installed") : t("Sign in to {agent} to see its models", { agent: name })}</span> : undefined}>
      <span className="models-controls grid grid-cols-[minmax(0,12rem)_minmax(0,11.5rem)] [@media(max-width:640px)]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] [@media(max-width:640px)]:w-full gap-2 min-w-0">
        {picking ? <SettingsSelect id={modelId} aria-label={`${name} · ${t("Model")}`} value={model} onChange={(event) => {
          if (event.target.value === OTHER_MODEL) { setTyping(true); setToBox(true); return; }
          setDraft(event.target.value);
          onModel(event.target.value);
        }}>
          <option value="">{t("Model")}: {t("Default")}</option>
          {listed.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
          <option value={OTHER_MODEL}>{t("Other model…")}</option>
        </SettingsSelect> : <input ref={box} id={modelId} className="input models-input w-full min-w-0" value={draft} placeholder={`${t("Model")}: ${t("Default")}`} aria-label={`${name} · ${t("Model")}`}
          list={suggestions.length > 0 ? `${modelId}-list` : undefined} aria-invalid={invalid || undefined} aria-describedby={invalid ? `${modelId}-error` : undefined}
          spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off"
          onChange={(event) => {
            const next = event.target.value;
            setDraft(next);
            setTyping(true);
            if (launchChoiceFault(agent, { model: next }) === null && next.trim() !== model) onModel(next.trim());
          }}
          // an emptied box goes back to the agent's list
          onBlur={() => { if (draft.trim() === "") setTyping(false); }} />}
        {suggestions.length > 0 && <datalist id={`${modelId}-list`}>{suggestions.map((alias) => <option key={alias} value={alias} />)}</datalist>}
        {/* an agent whose launch takes no effort level gets no effort choice: its cell stays, so the model boxes line up */}
        {efforts.length > 0 ? <SettingsSelect aria-label={`${name} · ${t("Effort")}`} value={effort} onChange={(event) => onEffort(event.target.value)}>
          <option value="">{t("Effort")}: {t("Default")}</option>
          {efforts.map((level) => <option key={level} value={level}>{t("Effort")}: {level}</option>)}
        </SettingsSelect> : <span aria-hidden="true" />}
      </span>
    </SettingsRow>
  );
}

/** Whether a pi this PC's server starts asks before each shell command (apps/host/approvals/pi.ts). */
export function PiApprovalsRow({ name, mark }: { name?: string; mark?: ReactNode }) {
  const { settings, update } = useSettings();
  const t = useT();
  if (useMachineId() !== "local") return null;
  // on as the other agents' "Run without asking" switches are: on skips asking
  const label = name ?? t("Run without asking");
  return (
    <SettingsRow icon={ShieldCheck} mark={mark} label={label} reset={["piApprovals"]}
      description={t("On: pi runs each shell command without asking, here and in its terminal. Applies from the next start.")}>
      <Toggle label={label} checked={!settings.piApprovals} onChange={(skip) => update({ piApprovals: !skip })} />
    </SettingsRow>
  );
}

/** Claude Code's permission mode a launch from Ovis adds (--permission-mode): Settings → Permissions, one row per agent */
export function ClaudePermissionRow({ name, mark }: { name?: string; mark?: ReactNode }) {
  const { settings, update } = useSettings();
  const t = useT();
  return <>
    <SettingsRow icon={ShieldCheck} mark={mark} wide label={name ?? t("Permission mode")} description={t("The permission mode a new Claude Code starts in when you open it from New workspace, New tab or New worktree. Agent default leaves it to Claude Code's own settings, and a running agent is not changed.")} keywords={CLAUDE_LAUNCH_MODES.map((mode) => claudeModeName(mode, t)).join(" ")} htmlFor="settings-claude-launch-mode" reset={["claudeLaunchMode"]}>
      <SettingsSelect id="settings-claude-launch-mode" value={settings.claudeLaunchMode} onChange={(event) => update({ claudeLaunchMode: event.target.value as ClaudeLaunchMode })}>
        {CLAUDE_LAUNCH_MODES.map((mode) => <option key={mode} value={mode}>{claudeModeName(mode, t)}</option>)}
      </SettingsSelect>
    </SettingsRow>
  </>;
}

/** Codex's sandbox and approvals a launch from Ovis adds (--sandbox, --ask-for-approval) */
export function CodexPermissionRow({ name, mark }: { name?: string; mark?: ReactNode }) {
  const { settings, update } = useSettings();
  const t = useT();
  return <>
    <SettingsRow icon={Shield} mark={mark} wide label={name ?? t("Sandbox and approvals")} description={t("The sandbox and approval preset a new Codex starts with when you open it from New workspace, New tab or New worktree. Agent default leaves it to Codex's own settings, and a running agent is not changed.")} keywords={CODEX_LAUNCH_MODES.map((mode) => codexModeName(mode, t)).join(" ")} htmlFor="settings-codex-launch-mode" reset={["codexLaunchMode"]}>
      <SettingsSelect id="settings-codex-launch-mode" value={settings.codexLaunchMode} onChange={(event) => update({ codexLaunchMode: event.target.value as CodexLaunchMode })}>
        {CODEX_LAUNCH_MODES.map((mode) => <option key={mode} value={mode}>{codexModeName(mode, t)}</option>)}
      </SettingsSelect>
    </SettingsRow>
  </>;
}


/**
 * herdr's integration for one agent (`integration.list`), read only: installing one writes into the
 * agent's hooks or settings, which this app leaves to the user, so it shows the command to run.
 */
function IntegrationRow({ integration, label }: { integration: AgentIntegration; label: string }) {
  const t = useT();
  const commandRef = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);
  const name = integration.label;
  if (integration.state === "current") {
    return (
      <SettingsRow icon={History} label={label} description={t("Installed")}>
        <Check className="settings-integration-check flex-none w-[var(--icon-size)] h-[var(--icon-size)] text-status-done" aria-hidden="true" />
      </SettingsRow>
    );
  }
  // the label is the name `herdr integration install` takes (antigravity_cli is antigravity-cli)
  const command = `herdr integration install ${name}`;
  const copy = async (): Promise<void> => {
    if (!(await copyText(command, commandRef.current))) return;
    setCopied(true);
    window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(false), 1600);
  };
  const state = integration.state === "outdated" ? t("Installed, but older than this herdr: run this to update it") : t("Not installed");
  return (
    <SettingsRow icon={History} label={label} description={t("herdr's own integration for resuming this agent's session. Installing it changes the agent's settings, so Ovis shows the command to run and does not install it itself.")} keywords={state} wide condition={<span className="settings-condition">{state}</span>}>
      <span className="settings-integration-action flex items-center gap-2 min-w-0">
        <code ref={commandRef} className="settings-integration-command block mt-[var(--space-half)] font-mono text-text-strong min-w-0 [overflow-wrap:anywhere]">{command}</code>
        <button type="button" className="btn" aria-label={t("Copy the command for {name}", { name })} onClick={() => void copy()}>{t(copied ? "Copied" : "Copy")}</button>
      </span>
    </SettingsRow>
  );
}

function AgentSkillRow({ skill, appVersion }: { skill: AgentSkill; appVersion: string }) {
  const t = useT();
  const versions = [...new Set(skill.copies.flatMap((copy) => copy.state === "installed" ? [copy.version ?? "?"] : []))];
  const customized = skill.copies.filter((copy) => copy.state === "customized");
  return (
    <SettingsRow icon={BookOpen} label={skill.name} keywords={t("Agent skills")}
      description={versions.length === 0 ? t("Not installed") : t("Installed {version} · this Ovis {app}", { version: versions.join(", "), app: appVersion })}
      condition={customized.length > 0 ? <span className="settings-condition">{customized.map((copy) => t("Your copy is customized, so Ovis leaves it as it is: {path}", { path: copy.path })).join(" ")}</span> : undefined}>
      <span />
    </SettingsRow>
  );
}

/**
 * The skills this PC's Ovis keeps current for coding agents (apps/host/services/agent-skills.ts): installed by itself on
 * every start, with Install or Update and Remove here, as `ovis skill` does in a terminal. This PC's only.
 */
function AgentSkillsGroup({ watching }: { watching: boolean }) {
  const t = useT();
  const [status, setStatus] = useState<AgentSkillsResponse | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const failed = (cause: unknown) => setProblem(cause instanceof Error ? cause.message : String(cause));
  useEffect(() => {
    let live = true;
    fetchAgentSkills().then((read) => { if (live) setStatus(read); }, (cause: unknown) => { if (live) failed(cause); });
    return () => { live = false; };
  }, []);
  const change = (action: AgentSkillsChange["action"]): void => {
    setBusy(true);
    // a change can fail part way: what is there now is read again, under the change's own error
    changeAgentSkills(action).then((changed) => { setStatus(changed); setProblem(null); }, (cause: unknown) => {
      failed(cause);
      return fetchAgentSkills().then(setStatus, () => undefined);
    }).finally(() => setBusy(false));
  };
  if (status === null && problem === null) return null;
  const copies = status?.skills.flatMap((skill) => skill.copies) ?? [];
  const missing = copies.some((copy) => copy.state === "missing");
  const ours = copies.some((copy) => copy.state === "installed");
  return (
    <section className="settings-section" data-section="agent-skills" tabIndex={-1} aria-label={t("Agent skills")}>
      <SettingsGroup>
        <SettingsRow icon={BookOpen} label={t("Agent skills")} wide
          description={t("Ovis updates these skills in ~/.agents/skills and in the skills folders of Claude Code and Antigravity when present. Copies you edited or linked stay as they are.")}
          condition={status?.removed ? <span className="settings-condition">{t("Removed: Ovis installs none until you install them again.")}</span> : undefined}>
          {!watching && status !== null ? <span className="flex flex-wrap gap-2">
            {(missing || status.outdated || status.removed) && <button type="button" className="btn" disabled={busy} onClick={() => change("install")}>{status.outdated && !status.removed ? t("Update to {version}", { version: status.app_version }) : t("Install")}</button>}
            {ours && <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => change("remove")}>{t("Remove")}</button>}
          </span> : <span />}
        </SettingsRow>
        {status?.skills.map((skill) => <AgentSkillRow key={skill.name} skill={skill} appVersion={status.app_version} />)}
      </SettingsGroup>
      {problem !== null && <p className="settings-hint agents-note mt-2 mb-0 text-status-blocked" role="alert">{problem}</p>}
    </section>
  );
}

function ProviderAccounts({ id, providers, removed, onLocalLogin, onFollow }: { readonly id: UsageProviderId; readonly providers: readonly ProviderUsage[]; readonly removed: readonly ProviderUsage[]; readonly onLocalLogin: ((paneId: string) => void) | undefined; readonly onFollow: (request: FollowedSignIn) => void }) {
  const { settings, update } = useSettings();
  const t = useT();
  const all = orderProviders(providers, settings.usageOrder);
  const ordered = all.filter((usage) => usage.id === id);
  const move = (key: string, by: -1 | 1) => {
    const group = moveInOrder(ordered.map((usage) => usage.key), [], key, by);
    let index = 0;
    const keys = all.map((usage) => usage.id === id ? group[index++] ?? usage.key : usage.key);
    update({ usageOrder: [...keys, ...settings.usageOrder.filter((known) => !keys.includes(known))] });
  };
  const restorable = onLocalLogin ? removed.filter((usage) => usage.id === id) : [];
  // none signed in: the count beside Accounts says 0, and its Add account is the way on
  return <>{ordered.length === 0 ? null : <ol className="agents-accounts" aria-label={PROVIDER_NAME[id]}>
    {ordered.map((usage, index) => {
      const shown = usage as ShownUsage;
      const now = Date.now();
      const name = usageName(usage);
      const hidden = settings.usageHidden.includes(usage.key);
      // another tool's record is no sign-in Ovis holds: its row names that tool, and its status says how long ago it
      // read, as an old record once the tool stopped.
      const recordOnly = !isSignIn(usage);
      const recordedAt = shown.checkedAtOnDevice !== undefined ? new Date(shown.checkedAtOnDevice).toISOString() : usage.checked_at;
      const age = usage.recorded ? [...(usage.recorded.stale ? [t("Old record")] : []), lastSeen(recordedAt, now)] : [];
      const status = recordOnly ? age.join(" · ") : usage.problem === null ? t("Signed in") : {
        expired: t("Expired"), failed: t("Failed"), rate_limited: t("Failed"), locked: t("Failed"),
      }[usage.problem];
      const limit = glanceWindow(usage, settings.usageGlance);
      const facts = [
        recordedBy(usage) ?? (isHubAccount(usage) ? t("Hub") : t("This PC")),
        ...(recordOnly ? [] : age),
        usage.plan,
        limit && !startedOver(limit, now) ? `${windowLabel(limit)} ${meterText(limit, settings.usageCount)}` : null,
      ].filter((fact): fact is string => Boolean(fact));
      return <li key={usage.key} className={`usage-accounts-row${hidden ? " is-hidden" : ""}`}>
        <div className="usage-account-identity flex flex-1 flex-col min-w-0 gap-1 py-2">
          <span className="usage-accounts-account" title={usage.account ?? undefined}>{usage.account ?? PROVIDER_NAME[id]}</span>
          <span className="usage-account-meta flex items-center flex-wrap gap-2 text-text-dim text-xs">
            <span>{facts.map((fact, nth) => <Fragment key={nth}>{nth > 0 && " "}<span className="usage-account-fact inline-block">{fact}{nth < facts.length - 1 && " ·"}</span></Fragment>)}</span>
            <span className={`usage-account-status${usage.problem ? " has-problem" : ""}${recordOnly ? " is-recorded" : ""} inline-flex items-center gap-1 before:content-[''] before:w-1 before:h-1 before:rounded-pill ${recordOnly ? "before:bg-text-dim" : usage.problem ? "before:bg-status-blocked" : "before:bg-status-done"}`} title={recordedNote(shown, now)?.join("\n")}>{status}</span>
          </span>
          {onLocalLogin && canSignInAgain(usage) && <UsageSignInAgain usage={usage} onStarted={onLocalLogin} onFollow={onFollow} />}
        </div>
        <span className="usage-accounts-actions">
          <button type="button" className="icon-button" aria-label={t("Move {name} up", { name })} title={t("Move {name} up", { name })} disabled={index === 0} onClick={() => move(usage.key, -1)}><ChevronUp aria-hidden="true" /></button>
          <button type="button" className="icon-button" aria-label={t("Move {name} down", { name })} title={t("Move {name} down", { name })} disabled={index === ordered.length - 1} onClick={() => move(usage.key, 1)}><ChevronDown aria-hidden="true" /></button>
          <button type="button" className="icon-button usage-accounts-visibility" role="switch" aria-checked={!hidden} aria-label={t("Show {name}", { name })} title={t("Show {name}", { name })}
            onClick={() => update({ usageHidden: hidden ? settings.usageHidden.filter((key) => key !== usage.key) : [...settings.usageHidden, usage.key] })}>
            {hidden ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          </button>
          {onLocalLogin && !isHubAccount(usage) && <UsageRemoveAccount usage={usage} />}
        </span>
      </li>;
    })}
  </ol>}
  <UsageRemovedAccounts removed={restorable} />
  </>;
}

/** None for an agent whose sign-in is not read: the list holds installed agents only, so Installed would say nothing. */
function stateLine(entry: AgentsPageRow, read: boolean, usesGeminiApiKey: boolean, t: Translate): { text: string; tone: "ok" | "warn" | "none" | "dim" } | null {
  if (usesGeminiApiKey) return { text: t("Using a Gemini API key"), tone: "dim" };
  const state = signInState(entry.provider, entry.accounts, read, entry.missing);
  switch (state.kind) {
    case "unknown": return null;
    case "none": return { text: t("Not signed in"), tone: "none" };
    case "unreadable": return { text: t("Sign-in unreadable: {command} is not installed", { command: state.command }), tone: "warn" };
    case "signed-in": return { text: state.count > 1 ? t("Signed in · {count} accounts", { count: state.count }) : state.account ? t("Signed in · {account}", { account: state.account }) : t("Signed in"), tone: "ok" };
    case "problem": return { text: state.count === 1 ? t("Its account needs attention") : t("{count} accounts · {problems} need attention", { count: state.count, problems: state.problems }), tone: "warn" };
    default: { const unexpected: never = state; throw new Error(String(unexpected)); }
  }
}

/**
 * One agent: a row that opens its details under it (`accordion`, a phone or a search), or, on a wide page as T3 Code's
 * Providers, a row of the list (`pick`, `open` its being chosen) beside the chosen one's details (`detail`)
 */
function AgentItem({ mode = "accordion", entry, open, onToggle, allProviders, removed, read, limitsOn, local, watching, integrationsRead, onLocalLogin, onAddAccount, onFollow }: {
  mode?: "accordion" | "pick" | "detail";
  entry: AgentsPageRow;
  open: boolean;
  onToggle: () => void;
  allProviders: readonly ProviderUsage[];
  removed: readonly ProviderUsage[];
  read: boolean;
  limitsOn: boolean;
  local: boolean;
  watching: boolean;
  integrationsRead: boolean;
  onLocalLogin: (paneId: string) => void;
  onAddAccount: (provider: UsageProviderId) => void;
  onFollow: (request: FollowedSignIn) => void;
}) {
  const t = useT();
  const { agent, provider, accounts } = entry;
  const usesGeminiApiKey = agent.state.auth_mode === "gemini-api-key";
  const line = stateLine(entry, read, usesGeminiApiKey, t);
  const again = read && !watching ? accounts.filter(canSignInAgain) : [];
  // an account another tool recorded is listed here, but the agent itself is still to be signed in
  const signedIn = accounts.filter(isSignIn);
  const detailsId = `agents-details-${agent.id}`;
  const action = usesGeminiApiKey || (mode === "accordion" && open) || watching || !read || provider === null || (entry.missing !== null && signedIn.length === 0) ? null
    : again.length === 1 ? <UsageSignInAgain usage={again[0]!} onStarted={onLocalLogin} onFollow={onFollow} />
      : signedIn.length === 0 ? <button type="button" className="btn agents-row-action flex-none inline-flex items-center gap-[var(--space-1-5)] [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)]" aria-label={t("Sign in to {agent}", { agent: agent.name })} onClick={() => provider === "claude" || provider === "codex" ? onFollow({ provider, default: true }) : onAddAccount(provider)}><KeyRound aria-hidden="true" /><span className="agents-row-action-label [@media(max-width:640px)]:hidden">{t("Sign in")}</span></button>
        : null;
  const signIn = agent.sign_in;
  const stateClass = (tone: "ok" | "warn" | "none" | "dim"): string => {
    const dot = "before:content-[''] before:inline-block before:w-[var(--dot-size-sm)] before:h-[var(--dot-size-sm)] before:mt-[calc(-1*var(--space-half))] before:mr-2 before:rounded-pill before:align-middle";
    if (tone === "ok") return `agents-state is-ok block text-text-dim text-sm ${dot} before:bg-status-done`;
    if (tone === "warn") return `agents-state is-warn block text-danger-text text-sm ${dot} before:bg-status-blocked`;
    if (tone === "none") return `agents-state is-none block text-text-dim text-sm ${dot} before:shadow-[inset_0_0_0_1.5px_var(--text-dim)]`;
    return "agents-state is-dim block text-text-dim text-sm";
  };
  const summaryClass = "agents-summary flex items-center gap-2 min-h-[var(--touch-target)] pr-4 [@media(max-width:640px)]:pr-3 pl-0 [&:not(:has(>.agents-row-action,>.usage-sign-in-again))]:pr-0 [&_.usage-sign-in-again]:flex-none";
  const toggleBase = "agents-toggle group flex flex-1 items-center gap-3 min-w-0 min-h-[var(--touch-target)] px-4 py-2 [@media(max-width:640px)]:px-3 [.agents-summary:has(>.agents-row-action,>.usage-sign-in-again)>&]:pr-2 border-0 rounded-md bg-transparent text-inherit [font:inherit] text-start [&>.agent-mark]:inline-flex [&>.agent-mark]:flex-none";
  const details = <>
      {agent.state.meets_min_version === false && agent.min_version !== null && <p className="agents-detail-note settings-condition m-0 text-text-dim text-sm leading-[var(--lh-base)]">{t("Ovis needs {version} or later.", { version: agent.min_version.version })}</p>}
      {!usesGeminiApiKey && provider !== null && (read ? <>
        {entry.missing !== null && <p className="agents-detail-note settings-condition m-0 text-text-dim text-sm leading-[var(--lh-base)]" role="status">{t("Ovis reads {agent}'s sign-in from the desktop keyring with {command}, which this PC does not have. Install it (the libsecret-tools package on Debian and Ubuntu, libsecret on Fedora and Arch), then open this page again.", { agent: agent.name, command: entry.missing })}</p>}
        <div className="agents-detail-head flex items-center justify-between text-text-dim text-sm [&_.btn]:inline-flex [&_.btn]:items-center [&_.btn]:gap-[var(--space-1-5)] [&_.btn_svg]:w-[var(--icon-size-md)] [&_.btn_svg]:h-[var(--icon-size-md)]">
          <span>{t("Accounts")} <span className="usage-account-count text-text-dim text-xs font-normal ms-1">{accounts.length}</span></span>
          {!watching && <button type="button" className="btn btn-ghost" onClick={() => onAddAccount(provider)}><Plus aria-hidden="true" />{t("Add account")}</button>}
        </div>
        {(entry.missing === null || accounts.length > 0) && <ProviderAccounts id={provider} providers={allProviders} removed={removed} onLocalLogin={watching ? undefined : onLocalLogin} onFollow={onFollow} />}
      </> : <p className="agents-detail-note m-0 text-text-dim text-sm leading-[var(--lh-base)]" role="status">{limitsOn ? t("Loading…") : t("Turn on plan limits to see accounts.")}</p>)}
      {!usesGeminiApiKey && provider === null && signIn !== null && (local && signIn.provider === null
        ? <p className="agents-detail-note m-0 text-text-dim text-sm leading-[var(--lh-base)]">{signIn.in_agent !== null ? t("{agent} signs in inside the agent ({how}). Ovis cannot read that sign-in, so it shows none here.", { agent: agent.name, how: signIn.in_agent }) : t("Ovis cannot read {agent}'s sign-in, so it shows none here.", { agent: agent.name })}</p>
        : !local && signIn.provider !== null ? <p className="agents-detail-note m-0 text-text-dim text-sm leading-[var(--lh-base)]">{t("Accounts are read on the PC Ovis runs on: they are under Other accounts.")}</p> : null)}
      {local && <AgentRuntimeRows agent={agent} />}
      {entry.integration !== null
        ? <div className="settings-card agents-detail-card"><IntegrationRow integration={entry.integration} label={t("Session resume")} /></div>
        : integrationsRead && <p className="agents-detail-note m-0 text-text-dim text-sm leading-[var(--lh-base)]">{t("herdr has no session resume for {agent}.", { agent: agent.name })}</p>}
  </>;
  if (mode === "detail") return (
    <section className="settings-card agents-detail-panel min-w-0" data-agent={agent.id} aria-label={agent.name}>
      <div className={summaryClass}>
        <span className={`${toggleBase} is-static cursor-default`}>
          <AgentMark agent={agent.id} size={22} />
          <span className="agents-summary-text flex flex-1 flex-col gap-[var(--space-half)] min-w-0">
            <span className="agents-summary-name flex flex-wrap items-baseline gap-2"><span className="settings-label">{agent.name}</span>{agent.state.version !== null && <span className="agents-version text-text-dim text-sm tabular-nums">{agent.state.version}</span>}</span>
            {line !== null && <span className={stateClass(line.tone)}>{line.text}</span>}
          </span>
        </span>
        {action}
      </div>
      <div className="agents-details flex flex-col gap-3 pt-0 pr-4 pb-4 pl-4 [@media(max-width:640px)]:px-3 [@media(max-width:640px)]:pb-3" id={detailsId}>{details}</div>
    </section>
  );
  return (
    <li className="agents-item group/item [&+.agents-item]:border-t [&+.agents-item]:border-border" data-agent={agent.id} data-section={provider === null ? undefined : `accounts-${provider}`} tabIndex={provider === null ? undefined : -1}>
      <div className={summaryClass}>
        <button type="button" className={`${toggleBase} cursor-pointer ${mode === "pick" ? "aria-pressed:bg-hover group-first/item:rounded-t-lg group-first/item:rounded-b-none group-last/item:rounded-b-lg group-last/item:rounded-t-none" : ""}`} aria-expanded={mode === "accordion" ? open : undefined} aria-pressed={mode === "pick" ? open : undefined} aria-controls={open ? detailsId : undefined} onClick={onToggle}>
          <AgentMark agent={agent.id} size={22} />
          <span className="agents-summary-text flex flex-1 flex-col gap-[var(--space-half)] min-w-0">
            <span className="agents-summary-name flex flex-wrap items-baseline gap-2"><span className="settings-label">{agent.name}</span>{agent.state.version !== null && <span className="agents-version text-text-dim text-sm tabular-nums">{agent.state.version}</span>}</span>
            {line !== null && <span className={stateClass(line.tone)}>{line.text}</span>}
          </span>
          {mode === "accordion" && <ChevronDown className="agents-chevron flex-none w-[var(--icon-size-md)] h-[var(--icon-size-md)] ml-auto text-text-dim transition-transform duration-[var(--dur-fast)] ease-in-out motion-reduce:transition-none group-aria-expanded:rotate-180" aria-hidden="true" />}
        </button>
        {mode === "accordion" && action}
      </div>
      {mode === "accordion" && open && <div className="agents-details flex flex-col gap-3 pt-0 pr-4 pb-4 pl-[calc(var(--space-4)+var(--mark-size)+var(--space-3))] [@media(max-width:640px)]:px-3 [@media(max-width:640px)]:pb-3" id={detailsId}>{details}</div>}
    </li>
  );
}

/** The status-line switch is Claude's, for networks that refuse its usage API. */
export function PlanLimits({ watching, machines = [] }: { watching: boolean; machines?: readonly UsageMachine[] }) {
  const { settings, update } = useSettings();
  const t = useT();
  const pc = useUsagePc();
  const statusline = useStatuslineSwitch(settings.showUsage);
  const remoteMachines = eligibleUsageRemotes(machines, pc);
  const resolved = resolveUsageSource(settings.usageSource, pc, machines);
  const selectedSource = resolved.mode === "all"
    ? ALL_USAGE_MACHINES
    : resolved.mode === "local"
      ? ""
      : resolved.canonicalId;
  const hasSavedSource = selectedSource !== "" && selectedSource !== ALL_USAGE_MACHINES
    && !remoteMachines.some((machine) => canonicalUsageSourceValue(machine) === selectedSource);
  return (
    <SettingsGroup section="plan-limits" className="agents-limits">
      <SettingsRow icon={Gauge} label={t("Plan limits")} description={t("Meters of your plans' limits, on every device: Used shows the share already spent, Remaining what is left, and Off hides them.")}
        keywords={`${t("Plan limits")} ${t("Show plan limits")} ${t("Meters show")}`} wide reset={settings.showUsage ? ["showUsage", "usageCount"] : ["showUsage"]}>
        <Segmented label={t("Plan limits")} value={settings.showUsage ? settings.usageCount : "off"} onChange={(shown) => update(shown === "off" ? { showUsage: false } : { showUsage: true, usageCount: shown })} options={[{ value: "off", label: t("Off") }, { value: "used", label: t("Used") }, { value: "left", label: t("Remaining") }] as const} />
      </SettingsRow>
      {settings.showUsage && <>
        {(remoteMachines.length > 0 || (selectedSource !== "" && selectedSource !== ALL_USAGE_MACHINES)) && (
          <SettingsRow icon={Monitor} label={t("Read usage from")} description={t("Combine connected PCs into one unified view, or pick a single PC. Falls back to this PC while offline.")} htmlFor="settings-usage-source" wide reset={["usageSource"]}>
            <SettingsSelect id="settings-usage-source" value={selectedSource} disabled={watching} onChange={(event) => update({ usageSource: event.target.value })}>
              {remoteMachines.length > 0 && <option value={ALL_USAGE_MACHINES}>{t("All PCs")}</option>}
              <option value="">{t("This PC")}</option>
              {remoteMachines.map((machine) => {
                const value = canonicalUsageSourceValue(machine);
                return (
                  <option key={value} value={value}>
                    {machine.state === "connected" ? machine.name : `${machine.name} · ${t("Offline")}`}
                  </option>
                );
              })}
              {hasSavedSource && <option value={selectedSource}>{`${selectedSource} · ${t("Offline")}`}</option>}
            </SettingsSelect>
          </SettingsRow>
        )}
        <SettingsRow icon={CalendarClock} label={t("Limit shown")} description={t("Which limit the meter shows first: the week's or the 5-hour session's. An account without that limit shows the one closest to running out.")} wide reset={["usageGlance"]}>
          <Segmented label={t("Limit shown")} value={settings.usageGlance} onChange={(usageGlance) => update({ usageGlance })} options={[{ value: "week", label: t("Weekly") }, { value: "session", label: t("Session") }]} />
        </SettingsRow>
        <SettingsRow icon={ArrowUpDown} label={t("Sort accounts")} description={t("Groups accounts by provider and orders each provider's accounts by saved order, most remaining, or most used.")} wide reset={["usageSort"]}>
          <Segmented label={t("Sort accounts")} value={settings.usageSort} onChange={(usageSort) => update({ usageSort })} options={[{ value: "manual", label: t("Saved order") }, { value: "remaining", label: t("Most left") }, { value: "used", label: t("Most used") }]} />
        </SettingsRow>
        {/* offered where Claude's own limits fail (the popover's Read from Claude's status line instead); here only to turn it off */}
        {statusline.state?.supported && statusline.state.installed && <SettingsRow icon={SquareTerminal} label={t("Read Claude's limits from its status line")}
          description={t("For networks that block Claude's usage service. It wraps Claude Code's status line on this PC to read the limits Claude shows there; your own status line keeps drawing as before, and turning this off puts Claude's settings back.")}>
          <Toggle label={t("Read Claude's limits from its status line")} checked={statusline.state.installed} disabled={statusline.busy || watching}
            onChange={(enabled) => void statusline.set(enabled)} />
        </SettingsRow>}
        {statusline.error && <p className="settings-hint account-error" role="alert">{statusline.error}</p>}
      </>}
    </SettingsGroup>
  );
}

/** the agent's binary and version as this PC found them, read only (T3 Code's provider page) */
function AgentRuntimeRows({ agent }: { agent: AgentCatalogRow }) {
  const t = useT();
  return (
    <div className="settings-card agents-detail-card" data-section={`agent-runtime-${agent.id}`}>
      <SettingsRow icon={SquareTerminal} label={t("Executable")}><code className="settings-fact agents-binary max-w-full overflow-hidden text-ellipsis whitespace-nowrap">{agent.state.binary ?? "—"}</code></SettingsRow>
    </div>
  );
}

function SectionHead({ children }: { children?: ReactNode }) {
  return <div className="agents-head flex items-center justify-end gap-3 [&_.btn]:inline-flex [&_.btn]:items-center [&_.btn]:gap-[var(--space-1-5)] [&_.btn_svg]:w-[var(--icon-size-md)] [&_.btn_svg]:h-[var(--icon-size-md)]">{children}</div>;
}

export function AgentsSettings({ watching, onLocalLogin, onOpenPane, onOpenGuide, view = "agents" }: AgentsSettingsProps) {
  const accountsView = view === "accounts";
  const t = useT();
  const { settings } = useSettings();
  const searching = useContext(SettingsQuery).length > 0;
  const api = useMachineApi();
  const machineId = useMachineId();
  const local = machineId === "local";

  const [catalog, setCatalog] = useState<{ machineId: string; agents: AgentCatalogRow[]; pathProblem: string | null; windows: boolean } | null>(null);
  const [catalogError, setCatalogError] = useState<UserError | null>(null);
  const [reads, setReads] = useState(0);
  const [checking, setChecking] = useState(false);
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({});
  const checkAgain = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const abort = new AbortController();
    setCatalogError(null);
    setChecking(true);
    fetchAgentCatalog(machineId, abort.signal, reads > 0).then(
      (answer) => setCatalog({ machineId, agents: answer.agents, pathProblem: answer.path_problem ?? null, windows: answer.platform === "windows" }),
      (reason: unknown) => {
        if (abort.signal.aborted) return;
        setCatalogError(reason instanceof ApiError && reason.status === 404 ? { message: t("This PC's Ovis cannot install agents yet. Update it, then try again."), detail: null } : userErrorMessage(reason));
      },
    ).finally(() => { if (!abort.signal.aborted) setChecking(false); });
    return () => abort.abort();
  }, [machineId, reads, t]);
  const finished = (agent: string): void => {
    const at = document.activeElement;
    const lost = at === null || at === document.body || at.closest("li")?.querySelector(`[data-agent="${CSS.escape(agent)}"]`) != null;
    setReads((count) => count + 1);
    if (lost) checkAgain.current?.focus();
  };

  const [integrations, setIntegrations] = useState<IntegrationsResult | null>(null);
  useEffect(() => {
    let live = true;
    void loadIntegrations(api.fetchIntegrations).then((outcome) => { if (live) setIntegrations({ machineId, outcome }); });
    return () => { live = false; };
  }, [api, machineId]);
  const integrationOutcome = outcomeFor(integrations, machineId);

  // the existing switch still decides whether sign-ins are sent to usage endpoints
  const usage = useUsage(settings.showUsage);
  const [hub, setHub] = useState<CLIProxyStatus | null>(null);
  const [hubError, setHubError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ kind: "add"; provider: UsageProviderId | null } | { kind: "hub" } | null>(null);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [signingIn, setSigningIn] = useState<FollowedSignIn | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    void cliProxyRequest<CLIProxyStatus>("", { signal: controller.signal }).then(setHub)
      .catch((cause: unknown) => { if (!controller.signal.aborted) setHubError(cause instanceof Error ? cause.message : t("Hub request failed")); });
    return () => controller.abort();
  }, [t]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // a wide page lists the agents beside the chosen one's details; a phone or a search opens each under its row
  const split = useMediaQuery("(min-width: 900px)") && !searching;
  const [picked, setPicked] = useState<string | null>(null);
  const toggle = (id: string): void => setOpen((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const agents = catalog !== null && catalog.machineId === machineId ? catalog.agents : null;
  const providers = settings.showUsage ? usage.report?.providers ?? [] : [];
  const page = agents === null && catalogError === null ? null : agentsPage({ agents: agents ?? [], providers, missing: settings.showUsage ? usage.report?.missing_commands ?? [] : [], integrations: integrationOutcome?.kind === "list" ? integrationOutcome.integrations : [], accountsHere: local });
  const removed = settings.showUsage ? usage.report?.removed ?? [] : [];
  const otherProviders = [...new Set([...(page?.otherProviders ?? providers.map((entry) => entry.id)),
    ...removed.map((entry) => entry.id).filter((id) => !page?.rows.some((row) => row.provider === id))])];
  const failed = Object.values(failures);
  const integrationNote = integrationOutcome === null ? null
    : integrationOutcome.kind === "unsupported" ? <p className="settings-hint agents-note mt-2 mb-0" role="status">{t("This PC's bridge does not offer agent integrations yet. It will after its next runtime update.")}</p>
      : integrationOutcome.kind === "error" ? <p className="settings-hint agents-note mt-2 mb-0" role="alert">{integrationOutcome.message}</p> : null;

  const otherIntegrations = page?.otherIntegrations ?? [];
  const itemProps = { allProviders: providers, removed, read: settings.showUsage && usage.report !== null, limitsOn: settings.showUsage, local, watching, integrationsRead: integrationOutcome?.kind === "list",
    onLocalLogin, onAddAccount: (provider: UsageProviderId) => setDialog({ kind: "add", provider }), onFollow: setSigningIn };
  return (
    <SettingsBare.Provider value={true}>
      {!accountsView && <>
      {/* the first-run guide again (lib/setupGuide.ts): it sets up this PC, and a watching device is never shown it */}

      <section className="settings-section" data-section="agents-installed" tabIndex={-1} aria-label={t("On this PC")}>
        <SectionHead>
              {!watching && local && <button type="button" className="btn btn-ghost" data-section="guide" title={t("Opens the first-run guide again, from its first step, to install coding agents on this PC and connect them. What was set up before stays as it is.")}
            onClick={() => { onOpenGuide(); openSetupGuide(); }}><Compass aria-hidden="true" />{t("Setup guide")}</button>}
          {/* aria-disabled, not disabled: a press keeps the focus it had instead of dropping it to the page */}
          <button type="button" ref={checkAgain} className="btn btn-ghost agents-check-again min-w-[7.5rem] justify-center aria-disabled:opacity-55 aria-disabled:cursor-default aria-disabled:hover:bg-transparent" aria-disabled={checking || undefined} aria-busy={checking || undefined} onClick={() => { if (!checking) setReads((count) => count + 1); }}><RotateCw aria-hidden="true" />{t(checking ? "Checking…" : "Check again")}</button>
        </SectionHead>
        {catalog !== null && catalog.machineId === machineId && catalog.pathProblem !== null && <p className="settings-hint agents-note mt-2 mb-0" role="status">{t("An agent your shell's startup file (.zshrc) puts on PATH may be missing here: Ovis could not read that PATH. Check again reads it once more.")}<br /><code>{catalog.pathProblem}</code></p>}
        {catalogError !== null && <p className="settings-hint agents-note mt-2 mb-0" role="alert">{catalogError.message}{catalogError.detail !== null && <><br /><code>{catalogError.detail}</code></>}</p>}
        {agents === null ? catalogError === null && <div className="settings-card"><p className="settings-item settings-hint" role="status">{t("Loading…")}</p></div>
          : page === null ? null
            : page.rows.length === 0 ? <div className="settings-card"><p className="settings-item settings-hint">{page.installsUnknown ? t("Ovis cannot tell which agents this PC has. Install them from a terminal on it.") : t("None on this PC yet.")}</p></div>
              : split ? (() => {
                const chosen = page.rows.find((entry) => entry.agent.id === picked) ?? page.rows[0]!;
                return <div className="agents-split grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-4">
                  <ul className="settings-card agents-card agents-pick list-none m-0 p-0">
                    {page.rows.map((entry) => <AgentItem key={entry.agent.id} mode="pick" entry={entry} open={entry === chosen} onToggle={() => setPicked(entry.agent.id)} {...itemProps} />)}
                  </ul>
                  <AgentItem key={chosen.agent.id} mode="detail" entry={chosen} open onToggle={() => undefined} {...itemProps} />
                </div>;
              })()
              : <ul className="settings-card agents-card list-none m-0 p-0">
                {page.rows.map((entry) => <AgentItem key={entry.agent.id} entry={entry} open={open.has(entry.agent.id)} onToggle={() => toggle(entry.agent.id)} {...itemProps} />)}
              </ul>}
        {integrationNote}
      </section>

      {otherIntegrations.length > 0 && <details className="settings-section agents-more group [&:not([open])>:not(summary)]:hidden" data-section="integrations" tabIndex={-1} open={searching || undefined}>
        <summary className="agents-more-toggle inline-flex items-center gap-2 min-h-[var(--control-h)] pointer-coarse:min-h-[var(--touch-target)] px-[calc(var(--space-4)+var(--hairline))] text-text-dim text-sm font-semibold cursor-pointer list-none [&::-webkit-details-marker]:hidden"><ChevronRight className="agents-more-chevron w-[var(--icon-size-md)] h-[var(--icon-size-md)] transition-transform duration-[var(--dur-fast)] ease-in-out motion-reduce:transition-none group-open:rotate-90" aria-hidden="true" />{t("Other agents herdr knows ({count})", { count: otherIntegrations.length })}</summary>
        {[otherIntegrations.filter((integration) => integration.available), otherIntegrations.filter((integration) => !integration.available)].map((rows, index) => rows.length > 0 &&
          <div key={index} className="settings-card agents-integrations" data-section={index === 1 ? "integrations-missing" : undefined} tabIndex={index === 1 ? -1 : undefined}>
            {rows.map((integration) => <IntegrationRow key={integration.target} integration={integration} label={integration.label} />)}
          </div>)}
      </details>}

      {local && <AgentSkillsGroup watching={watching} />}
      </>}

      {accountsView && <section className="settings-section" data-section="other-accounts" tabIndex={-1} aria-label={t("Other accounts")}>
        <SettingsGroup>
          <SettingsRow icon={Users} label={t("Other accounts")} description={t("Accounts of providers that none of the agents listed above signs in to, such as Cursor or an agent this PC does not have.")}
            condition={!local ? <span className="settings-condition">{t("Accounts are read on the PC Ovis runs on.")}</span> : undefined}>
            {!watching ? <button ref={addButton} className="btn btn-ghost" type="button" onClick={() => setDialog({ kind: "add", provider: null })}><Plus aria-hidden="true" />{t("Add account")}</button> : <span />}
          </SettingsRow>
        </SettingsGroup>
        {/* which providers no listed agent signs in to is known once the agents are read */}
        {settings.showUsage && page === null && <p className="settings-note settings-hint" role="status">{t("Loading…")}</p>}
        {settings.showUsage && page !== null && otherProviders.map((id) => <SettingsGroup key={id} className="usage-accounts usage-provider" section={page === null ? undefined : `accounts-${id}`}>
          <div className="settings-item usage-provider-heading flex-row items-center gap-2 text-text-strong font-medium">
            <AgentMark agent={PROVIDER_MARK[id]} size={20} /><span>{PROVIDER_NAME[id]}</span>
            <span className="usage-account-count text-text-dim text-xs font-normal ms-1">{providers.filter((entry) => entry.id === id).length}</span>
          </div>
          <ProviderAccounts id={id} providers={providers} removed={removed} onLocalLogin={watching ? undefined : onLocalLogin} onFollow={setSigningIn} />
        </SettingsGroup>)}
        {settings.showUsage && providers.length === 0 && <p className="settings-note settings-hint">{usage.loading ? t("Loading…") : t("No accounts yet.")}</p>}
        {hubError && <p className="settings-hint account-error text-status-blocked" role="alert">{hubError}</p>}
        {hub?.configured && <SettingsGroup className="usage-connection-card" section="usage-connection">
          <div className="settings-item usage-connection flex-row items-center flex-wrap gap-3 [&>svg]:shrink-0 [&>svg]:text-text-dim">
            <Network size={20} aria-hidden="true" />
            <div className="usage-connection-info flex flex-1 flex-col min-w-0 gap-1 [&_.settings-hint]:[overflow-wrap:anywhere]"><span className="settings-label">{t("Hub")}</span><span className="settings-hint" role="status">{hub.url} · {hub.ok ? t("Connected") : hub.problem ?? t("Check the hub connection")}</span></div>
            {!watching && <div className="usage-connection-actions flex flex-wrap ms-auto [@media(max-width:640px)]:basis-full [@media(max-width:640px)]:justify-end">
              <button className="btn btn-ghost" type="button" onClick={() => setDialog({ kind: "hub" })}>{t("Edit")}</button>
              <button className="btn btn-ghost" type="button" onClick={() => setConfirmRemoval(true)}>{t("Remove")}</button>
            </div>}
          </div>
        </SettingsGroup>}
      </section>}

      {!accountsView && !watching && page !== null && page.installable.length > 0 && <details className="settings-section agents-more group [&:not([open])>:not(summary)]:hidden" data-section="install">
        <summary className="agents-more-toggle inline-flex items-center gap-2 min-h-[var(--control-h)] pointer-coarse:min-h-[var(--touch-target)] px-[calc(var(--space-4)+var(--hairline))] text-text-dim text-sm font-semibold cursor-pointer list-none [&::-webkit-details-marker]:hidden"><ChevronRight className="agents-more-chevron w-[var(--icon-size-md)] h-[var(--icon-size-md)] transition-transform duration-[var(--dur-fast)] ease-in-out motion-reduce:transition-none group-open:rotate-90" aria-hidden="true" />{t("Install another agent ({count})", { count: page.installable.length })}</summary>
        <ul className="setup-found settings-agent-tiles">
          {page.installable.map((agent) => (
            <AgentTile key={`${machineId}:${agent.id}`} agent={agent} has={false} machineId={machineId}
              onOpenTerminal={(paneId) => onOpenPane(machineId, paneId)}
              onInstalled={finished}
              onError={(id, message) => setFailures((current) => {
                const { [id]: _gone, ...rest } = current;
                return message === null ? rest : { ...rest, [id]: message };
              })} />
          ))}
        </ul>
        {failed.length > 0 && <p className="settings-hint settings-agent-error mt-2 mb-0 text-status-blocked" role="alert">{failed.join(" ")}</p>}
      </details>}


      {confirmRemoval && <ConfirmDialog title={t("Remove hub?")}
        body={t("Its accounts disappear from this list. The hub itself is not changed.")}
        confirmLabel={t("Remove")} onClose={() => setConfirmRemoval(false)} onConfirm={async () => {
          const status = await cliProxyRequest<CLIProxyStatus>("", { method: "DELETE" });
          setHub(status); setConfirmRemoval(false); refreshUsageStore();
          requestAnimationFrame(() => addButton.current?.focus());
        }} />}
      {signingIn && <UsageSignInDialog request={signingIn} onOpenTerminal={(paneId) => { setSigningIn(null); onLocalLogin(paneId); }} onSignedIn={() => refreshUsageStore()} onClose={() => setSigningIn(null)} />}
      {dialog && <UsageAccountDialog editHub={dialog.kind === "hub"} provider={dialog.kind === "add" ? dialog.provider : null} hub={hub} onHubChanged={setHub} onAccountsChanged={() => refreshUsageStore()} onLocalLogin={onLocalLogin} onClose={() => setDialog(null)} />}
    </SettingsBare.Provider>
  );
}
