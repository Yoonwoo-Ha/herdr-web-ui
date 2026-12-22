import { useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";

import type { AgentCatalogRow } from "../../../../packages/protocol/agent-catalog.ts";
import { ApiError } from "@ovis/sdk/host";
import { fetchAgentCatalog } from "../lib/api.ts";
import { addableAgents } from "../lib/agentList.ts";
import { canBeCollie } from "../lib/collie.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { userErrorMessage, type UserError } from "../lib/userError.ts";
import { AgentTile } from "./AgentTile.tsx";

export interface AddAgentPanelProps {
  /** only the agents that can be a project's Collie (lib/collie.ts) */
  collie?: boolean;
  onReady: (agent: string) => void;
  onOpenTerminal: (paneId: string) => void;
  onBack: () => void;
}

export function AddAgentPanel({ collie = false, onReady, onOpenTerminal, onBack }: AddAgentPanelProps) {
  const t = useT();
  const machineId = useMachineId();
  const [agents, setAgents] = useState<AgentCatalogRow[] | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({});
  const back = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const abort = new AbortController();
    fetchAgentCatalog(machineId, abort.signal).then(
      (catalog) => setAgents(addableAgents(catalog.agents).filter(({ id }) => !collie || canBeCollie(id))),
      (reason: unknown) => {
        if (abort.signal.aborted) return;
        // a PC on an Ovis from before the catalog answers 404 for it
        setError(reason instanceof ApiError && reason.status === 404 ? { message: t("This PC's Ovis cannot install agents yet. Update it, then try again."), detail: null } : userErrorMessage(reason));
      },
    );
    return () => abort.abort();
  }, [machineId, t, collie]);

  useEffect(() => {
    if (agents === null && error === null) return;
    const install = document.querySelector<HTMLElement>(".add-agent .setup-tile-install");
    (install ?? back.current)?.focus();
  }, [agents, error]);

  const failed = Object.values(failures);
  return (
    <div className="add-agent flex flex-col gap-3">
      {error !== null ? (
        <p className="field-hint add-agent-error m-0 text-status-blocked" role="alert">{error.message}{error.detail !== null && <><br /><code>{error.detail}</code></>}</p>
      ) : agents === null ? (
        <p className="field-hint" role="status">{t("Loading…")}</p>
      ) : agents.length === 0 ? (
        <p className="field-hint" role="status">{t("No other agents to install here.")}</p>
      ) : (
        <ul className="setup-found" aria-label={t("Agents you can install")}>
          {agents.map((agent) => (
            <AgentTile key={agent.id} agent={agent} has={false} machineId={machineId} onOpenTerminal={onOpenTerminal}
              onInstalled={onReady}
              onError={(id, message) => setFailures((current) => {
                const { [id]: _gone, ...rest } = current;
                return message === null ? rest : { ...rest, [id]: message };
              })} />
          ))}
        </ul>
      )}
      {failed.length > 0 && <p className="field-hint add-agent-error m-0 text-status-blocked" role="alert">{failed.join(" ")}</p>}
      <div className="add-agent-actions flex gap-2">
        <button type="button" ref={back} className="btn btn-ghost inline-flex items-center gap-1.5" onClick={onBack}><ArrowLeft className="h-[15px] w-[15px]" aria-hidden="true" />{t("Back")}</button>
      </div>
    </div>
  );
}
