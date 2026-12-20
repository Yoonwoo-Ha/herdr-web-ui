import { useEffect, useState, type ReactNode } from "react";
import { ShieldOff } from "lucide-react";

import { useT } from "../lib/i18n.ts";
import { useSettings } from "../lib/settings.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { fetchAgentCatalog } from "../lib/api.ts";
import { AGENT_PERMISSIONS, launchCapabilities, PERMISSION_ON, permissionOptions, skipPermission, withPermission } from "../lib/agentLaunchMode.ts";
import type { AgentCatalogRow } from "../../../../packages/protocol/agent-catalog.ts";
import { agentDisplayName } from "../../../../packages/protocol/agent-names.ts";
import { SUPPORTED_AGENT_KINDS } from "../../../../packages/protocol/supported-agents.ts";
import { AgentMark } from "./AgentMark.tsx";
import { ClaudePermissionRow, CodexPermissionRow, PiApprovalsRow, PlanLimits } from "./AgentsSettings.tsx";
import { LaunchDefaultRow, LaunchDefaultsHeader } from "./LaunchModelFields.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { isHubAccount, PROVIDER_MARK, recordedNote, usageSourceNote, useUsage, visibleUsageAccounts, type UsageMachine } from "../lib/usage.ts";
import { AccountLabel, UsageProblemNote, UsageWindowRows } from "./UsageMeters.tsx";
import { PROVIDER_NAME } from "../lib/usage-provider-names.ts";
import { SettingsBare, SettingsGroup, SettingsRow, SettingsSelect, Toggle } from "./SettingsControls.tsx";
import { badgeClasses } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { framePanelClasses, UiFrame } from "./ui/Frame.tsx";

/** the agents this PC's catalog lists, harnesses and assistants such as Hermes alike (null until it answers) */
function useCatalogAgents(): { agents: AgentCatalogRow[] | null; failed: boolean; retry: () => void } {
  const machineId = useMachineId();
  const [agents, setAgents] = useState<AgentCatalogRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setAgents(null);
    setFailed(false);
    fetchAgentCatalog(machineId, abort.signal).then(
      (answer) => setAgents(answer.agents),
      () => { if (!abort.signal.aborted) setFailed(true); },
    );
    return () => abort.abort();
  }, [machineId, reads]);
  return { agents, failed, retry: () => setReads((count) => count + 1) };
}

/** a catalog read that failed: said in place, with its retry */
function CatalogFailed({ retry }: { retry: () => void }) {
  const t = useT();
  return <p className="settings-item settings-hint" role="alert">{t("Could not read this PC's agents.")} <button type="button" className="btn btn-ghost" onClick={retry}>{t("Try again")}</button></p>;
}

/** Ovis's own saved settings: Claude Code's mode, Codex's sandbox and approvals, pi's ask before shell commands */
const SAVED = new Set(["claude", "codex", "pi"]);
const OWN_NAMES: Readonly<Record<string, string>> = { claude: "Claude Code", codex: "Codex", pi: "pi" };

/**
 * Settings → Permissions: every agent Ovis supports, one row each with what its launch really takes, and one action
 * that sets them all to skip asking. Ovis adds launch flags only; the agents' own config files are never written.
 */
export function PermissionsPage({ watching }: { watching: boolean }) {
  const t = useT();
  const { settings, update } = useSettings();
  const local = useMachineId() === "local";
  const { agents, failed, retry } = useCatalogAgents();
  const [confirming, setConfirming] = useState(false);
  const mark = (id: string): ReactNode => <AgentMark agent={id} size={16} />;
  const choose = (id: string, value: string): void => update((latest) => withPermission(latest, id, value));
  const skipAll = (): void => update({
    claudeLaunchMode: "bypassPermissions",
    codexLaunchMode: "fullAccess",
    agentPermissions: Object.fromEntries(Object.entries(AGENT_PERMISSIONS).filter(([id]) => SUPPORTED_AGENT_KINDS.has(id)).map(([id, permission]) => [id, skipPermission(permission)])),
    ...(local ? { piApprovals: false } : {}),
  });
  const row = (agent: AgentCatalogRow): ReactNode => {
    const id = agent.id;
    if (id === "claude") return <ClaudePermissionRow key={id} name={agent.name} mark={mark(id)} />;
    if (id === "codex") return <CodexPermissionRow key={id} name={agent.name} mark={mark(id)} />;
    if (id === "pi") return <PiApprovalsRow key={id} name={`${agent.name} · ${t("Run without asking")}`} mark={mark(id)} />;
    const permission = Object.hasOwn(AGENT_PERMISSIONS, id) ? AGENT_PERMISSIONS[id]! : null;
    const value = settings.agentPermissions[id] ?? "";
    const reset = { changed: value !== "", restore: () => choose(id, "") };
    if (permission?.kind === "switch") {
      const label = `${agent.name} · ${t("Run without asking")}`;
      return (
        <SettingsRow key={id} mark={mark(id)} label={label} keywords={permission.args.join(" ")} resetAlso={reset}>
          <Toggle label={label} checked={value === PERMISSION_ON} onChange={(on) => choose(id, on ? PERMISSION_ON : "")} />
        </SettingsRow>
      );
    }
    if (permission?.kind === "modes") return (
      <SettingsRow key={id} mark={mark(id)} label={agent.name} keywords={[permission.flag, ...(permissionOptions(id, t) ?? []).map((option) => option.label)].join(" ")} wide resetAlso={reset}>
        <SettingsSelect aria-label={`${agent.name} ${permission.flag}`} value={value} onChange={(event) => choose(id, event.target.value)}>
          {(permissionOptions(id, t) ?? []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </SettingsSelect>
      </SettingsRow>
    );
    return null;
  };
  // Ovis's own three are drawn whatever the catalog answers: a failed read must not hide what Ovis keeps
  const own: AgentCatalogRow[] = (["claude", "codex", "pi"] as const).map((id) => agents?.find((agent) => agent.id === id) ?? ({ id, name: OWN_NAMES[id] } as AgentCatalogRow));
  const ordered = [...own, ...listed(agents, Object.keys(settings.agentPermissions)).filter((agent) => !SAVED.has(agent.id))].sort((a, b) => rank(a.id) - rank(b.id));
  return (
    <SettingsBare.Provider value="rows">
      {/* the one action for every agent, small at the list's head: the riskiest choice is not the page's first control */}
      {!watching && <div className="agents-head flex items-center justify-end gap-3 [.settings-search-page>&]:hidden [&_.btn]:inline-flex [&_.btn]:items-center [&_.btn]:gap-[var(--space-1-5)] [&_.btn_svg]:w-[var(--icon-size-md)] [&_.btn_svg]:h-[var(--icon-size-md)]" data-section="skip-all">
        <button type="button" className="btn btn-ghost" onClick={() => setConfirming(true)}><ShieldOff aria-hidden="true" />{t("Skip confirmations for every agent")}…</button>
      </div>}
      <SettingsGroup section="agent-permissions">
        {ordered.filter((agent) => rank(agent.id) < 2).map(row)}
        {failed ? <CatalogFailed retry={retry} /> : agents === null && <p className="settings-item settings-hint" role="status">{t("Loading…")}</p>}
      </SettingsGroup>
      {confirming && <ConfirmDialog title={t("Skip confirmations for every agent")} body={t("Every agent started from Ovis will run commands without asking. Each row's reset puts it back.")}
        confirmLabel={t("Apply")} onConfirm={async () => { skipAll(); setConfirming(false); }} onClose={() => setConfirming(false)} />}
    </SettingsBare.Provider>
  );
}

/** Ovis's own settings first, then the agents with a flag; one whose launch takes none is not listed */
function rank(id: string): number {
  return SAVED.has(id) ? 0 : Object.hasOwn(AGENT_PERMISSIONS, id) ? 1 : 2;
}

/**
 * The agents a topic page lists: the ones New workspace, New tab and New worktree can start (a setting for any other
 * would do nothing), from the catalog, and those with a saved value even while the catalog cannot be read, so a value
 * that still applies to every launch can always be seen and reset.
 */
function listed(agents: readonly AgentCatalogRow[] | null, saved: readonly string[]): AgentCatalogRow[] {
  const shown = (agents ?? []).filter((agent) => SUPPORTED_AGENT_KINDS.has(agent.id));
  const missing = saved.filter((id) => SUPPORTED_AGENT_KINDS.has(id) && !shown.some((agent) => agent.id === id));
  return [...shown, ...missing.map((id) => ({ id, name: agentDisplayName(id) }) as AgentCatalogRow)];
}

/** Settings → Models: the model and effort a new agent starts with, one row per agent whose launch takes them */
export function ModelsPage({ watching = false }: { watching?: boolean }) {
  const { settings } = useSettings();
  const { agents, failed, retry } = useCatalogAgents();
  // The two legacy settings are always available, including when the PC cannot list its agents.
  const names = new Map(listed(agents, Object.keys(settings.agentModels)).map(({ id, name }) => [id, name]));
  const rows = [...new Set(["claude", "codex", ...names.keys()])].filter((id) => launchCapabilities(id).model);
  return (
    <SettingsBare.Provider value="rows">
      <SettingsGroup section="agent-models">
        <LaunchDefaultsHeader />
        {rows.map((id) => <LaunchDefaultRow key={id} agent={id} name={names.get(id) ?? agentDisplayName(id)} watching={watching} />)}
        {failed && <CatalogFailed retry={retry} />}
      </SettingsGroup>
    </SettingsBare.Provider>
  );
}

/**
 * Settings → Usage: each plan account Ovis reads, with its plan, how much of its limit is used, when it resets and the
 * PC that read it (the device keeps every PC's latest reading of an account, #4997), then each agent Ovis has no usage
 * source for, greyed. The meters' own settings (Plan limits) head the page.
 */
export function UsagePage({ watching, machines = [] }: { watching: boolean; machines?: readonly UsageMachine[] }) {
  const t = useT();
  const { settings } = useSettings();
  const usage = useUsage(settings.showUsage, settings.usageSource);
  const remoteSource = usage.sourceStatus?.kind === "remote";
  const sourceNote = usage.sourceStatus ? usageSourceNote(usage.sourceStatus) : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!settings.showUsage) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, [settings.showUsage]);
  const { groups, accounts: providers } = settings.showUsage && usage.report
    ? visibleUsageAccounts(usage.report.providers, remoteSource ? [] : settings.usageOrder, remoteSource ? [] : settings.usageHidden, settings.usageSort, settings.usageGlance, now)
    : { groups: [], accounts: [] };
  return (
    <SettingsBare.Provider value="rows">
      <PlanLimits watching={watching} machines={machines} />
      {settings.showUsage && (
        <section className="settings-section" data-section="usage-accounts" tabIndex={-1}>
          {sourceNote && (
            <p
              className={cn(
                "settings-description settings-note usage-source-note m-0 px-[var(--settings-inset)]",
                usage.sourceStatus?.kind === "fallback" && "text-notice",
              )}
              role="status"
            >
              {sourceNote}
            </p>
          )}
          {providers.length === 0 ? (
            <div className="settings-card">
              <p className="settings-item settings-hint" role="status">{usage.loading ? t("Loading…") : t("No accounts yet.")}</p>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {/* each account grouped by provider and ordered by settings.usageSort, with a consistent header for single and multi-account providers */}
              {groups.map((group) => (
                <UiFrame key={group.id} className="gap-[var(--space-1-5)]">
                  <div className="usage-group-head flex flex-row items-center gap-2 px-3 pt-2 pb-1 text-text-strong text-meta font-semibold tracking-[var(--tracking-tight)]">
                    <AgentMark agent={PROVIDER_MARK[group.id]} size={16} />
                    <span>{PROVIDER_NAME[group.id]}</span>
                  </div>
                  {group.accounts.map((entry) => {
                    const originLabel = usage.sourceStatus?.kind === "remote" ? usage.sourceStatus.name : t("this PC");
                    const readOnLabel = entry.originPc !== undefined
                      ? (isHubAccount(entry) ? `${entry.originPc} · ${t("Hub")}` : entry.originPc)
                      : entry.readOn !== undefined
                        ? entry.readOn.pc
                        : entry.mergedSources === "local+hub"
                          ? `${originLabel} · ${t("Hub")}`
                          : isHubAccount(entry) ? t("Hub")
                            : usage.sourceStatus?.kind === "remote" ? usage.sourceStatus.name : null;
                    const recorded = recordedNote(entry, now);
                    const hasHeader = entry.account !== null || entry.plan !== null || readOnLabel !== null;
                    return (
                      <section
                        key={entry.key}
                        className={framePanelClasses(
                          cn(
                            "usage-provider usage-settings-account flex flex-col gap-[var(--space-2)] m-0 px-4 py-3",
                            entry.recorded?.stale && "is-stale",
                          ),
                        )}
                        aria-label={entry.account === null ? PROVIDER_NAME[entry.id] : `${PROVIDER_NAME[entry.id]} · ${entry.account}`}
                      >
                        {hasHeader && (
                          <header className="usage-provider-head flex items-center gap-2 min-w-0">
                            {entry.account !== null && (
                              <AccountLabel value={entry.account} className="flex-1 text-text-strong text-sm font-medium" />
                            )}
                            {entry.plan && <span className={badgeClasses("usage-plan capitalize [&.usage-plan]:text-text", { tone: "neutral", size: "compact", radius: "sm" })}>{entry.plan}</span>}
                            {readOnLabel && <span className={badgeClasses("usage-read-on ml-auto max-w-[40%] overflow-hidden text-ellipsis", { tone: "neutral", size: "compact", radius: "sm" })} title={entry.readOn?.pc ?? readOnLabel}>{readOnLabel}</span>}
                          </header>
                        )}
                        {recorded && <p className="usage-note usage-recorded m-0 text-text-dim text-xs [&>span]:block">{recorded.map((line) => <span key={line}>{line}</span>)}</p>}
                        <UsageProblemNote usage={entry} />
                        {entry.windows.length === 0 && !entry.credits && !entry.resets ? <p className="usage-note m-0 text-text-dim text-sm">{t("No limits read")}</p> : <UsageWindowRows usage={entry} now={now} count={settings.usageCount} />}
                      </section>
                    );
                  })}
                </UiFrame>
              ))}
            </div>
          )}
        </section>
      )}
    </SettingsBare.Provider>
  );
}
