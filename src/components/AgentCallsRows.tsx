import { useEffect, useState } from "react";
import { Crown, Network, ShieldCheck, Users, X } from "lucide-react";

import type { AgentCatalogRow } from "../../shared/agent-catalog.ts";
import { CALLABLE_HARNESSES, UNASKED_HARNESSES, harnessToolSetting, type HarnessToolSetting } from "../../shared/harness-tool.ts";
import { alwaysPairs, fetchAgentCatalog, revokeAlwaysPair, savePreferences, type AlwaysPair } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { userErrorMessage, type UserError } from "../lib/userError.ts";
import { useSettings } from "../lib/settings.ts";
import { ChipToggles, SettingsGroup, SettingsRow, Toggle } from "./SettingsControls.tsx";

/** Settings → Agent calls: listed only for this PC on herdr-core; a Windows PC does not offer it yet */
export function AgentCallsPage({ watching }: { watching: boolean }) {
  const machineId = useMachineId();
  const t = useT();
  const [catalog, setCatalog] = useState<{ agents: readonly AgentCatalogRow[]; windows: boolean } | null>(null);
  const [failed, setFailed] = useState<UserError | null>(null);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setFailed(null);
    fetchAgentCatalog(machineId, abort.signal).then(
      (answer) => setCatalog({ agents: answer.agents, windows: answer.platform === "windows" }),
      (reason: unknown) => { if (!abort.signal.aborted) setFailed(userErrorMessage(reason)); },
    );
    return () => abort.abort();
  }, [machineId, reads]);
  if (failed !== null && catalog === null) return (
    <p className="settings-item settings-hint" role="alert">
      {failed.message} <button type="button" className="btn btn-ghost" onClick={() => setReads((count) => count + 1)}>{t("Try again")}</button>
    </p>
  );
  return catalog === null || catalog.windows ? null : <AgentCallsRows agents={catalog.agents} watching={watching} />;
}

/**
 * Whether an agent Ovis starts on this PC may start other agents and give them work (docs/harness-tool.md). Off, it may
 * only look. The list offers installed agents with an ACP launch; actual starts still have to pass the server's checks.
 * Those that never ask before acting are named under it and are not selected for the person.
 * The grant is this PC's own: it is written straight to this PC's server, never through the tab's preference sync,
 * which carries unsent changes to whichever PC the tab shows next.
 */
export function AgentCallsRows({ agents, watching }: { agents: readonly AgentCatalogRow[]; watching: boolean }) {
  const t = useT();
  const { settings } = useSettings();
  const [saved, setSaved] = useState<HarnessToolSetting | null>(null);
  const [failed, setFailed] = useState(false);
  const [pairs, setPairs] = useState<readonly AlwaysPair[]>([]);
  useEffect(() => { void alwaysPairs().then(setPairs); }, []);
  const takeBack = (pair: AlwaysPair): void => {
    setFailed(false);
    revokeAlwaysPair(pair.id).then(() => alwaysPairs().then(setPairs), () => setFailed(true));
  };
  const held = settings.agentHarnessTool;
  useEffect(() => { if (saved !== null && JSON.stringify(saved) === JSON.stringify(held)) setSaved(null); }, [saved, held]);
  const setting = saved ?? held;
  const on = setting.level === "start";
  const callable = agents.filter((agent) => agent.state.installed === true && CALLABLE_HARNESSES.some((id) => id === agent.id));
  const unasked = callable.filter((agent) => UNASKED_HARNESSES.includes(agent.id)).map((agent) => agent.name).join(", ");
  const label = t("Let agents call other agents");
  const save = (next: HarnessToolSetting): void => {
    setFailed(false);
    setSaved(next);
    savePreferences({ settings: { agentHarnessTool: next } }).then(
      (answer) => setSaved(harnessToolSetting(answer.settings.agentHarnessTool)),
      () => { setSaved(null); setFailed(true); },
    );
  };
  const turn = (next: boolean): void => save(next
    ? { ...setting, level: "start", harnesses: setting.harnesses.length > 0 ? setting.harnesses : callable.map((agent) => agent.id).filter((id) => !UNASKED_HARNESSES.includes(id)) }
    : { ...setting, level: "view" });
  // Lead agents (FAP design 11): off unless the person turns it on; stored only while on
  const lead = (next: boolean): void => { const { lead: _was, ...rest } = setting; save(next ? { ...rest, lead: true } : rest); };
  const leadLabel = t("Lead agents");
  const choose = (id: string, chosen: boolean): void => save({ ...setting, harnesses: chosen ? [...setting.harnesses, id] : setting.harnesses.filter((harness) => harness !== id) });
  return (
    <SettingsGroup section="agent-calls">
      <SettingsRow icon={Network} label={label} description={t("On this PC only. Only you can approve requests.")}
        condition={failed ? <span className="settings-condition" role="alert">{t("Not saved: this PC did not answer. Try again.")}</span> : undefined}>
        <Toggle label={label} checked={on} disabled={watching} onChange={turn} />
      </SettingsRow>
      {on && callable.length > 0 && <SettingsRow icon={Users} label={t("Agents they may call")} wide
        condition={unasked === "" ? undefined : <span className="settings-condition">{t("{agents} runs code and commands without asking.", { agents: unasked })}</span>}>
        <ChipToggles label={t("Agents they may call")} disabled={watching} chips={callable.map((agent) => ({ label: agent.name, on: setting.harnesses.includes(agent.id), onChange: (chosen) => choose(agent.id, chosen) }))} />
      </SettingsRow>}
      {on && <SettingsRow icon={Crown} label={leadLabel} description={t("Agents you start here may open agents that edit files and run commands as you, for up to a day, each in its own workspace.")}>
        <Toggle label={leadLabel} checked={setting.lead === true} disabled={watching} onChange={lead} />
      </SettingsRow>}
      {pairs.length > 0 && <SettingsRow icon={ShieldCheck} label={t("Always allowed on other PCs")} description={t("They start there with no card. Remove one to be asked each time.")} wide>
        <ol className="quick-replies-list">
          {pairs.map((pair) => {
            const name = t("{agent} on {pc}", { agent: pair.caller, pc: pair.machine.name });
            return <li key={pair.id}>
              <span className="always-pair">{name}</span>
              <button type="button" className="icon-button" disabled={watching} aria-label={t("Remove {name}", { name })} title={t("Remove {name}", { name })} onClick={() => takeBack(pair)}><X aria-hidden="true" /></button>
            </li>;
          })}
        </ol>
      </SettingsRow>}
    </SettingsGroup>
  );
}
