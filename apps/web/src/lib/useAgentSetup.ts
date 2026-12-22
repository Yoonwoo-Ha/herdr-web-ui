import { useEffect, useReducer, useRef, useState } from "react";

import type { AgentCatalogRow, AgentTabStarted } from "../../../../packages/protocol/agent-catalog.ts";
import { fetchAgentCatalog, startAgentInstall } from "./api.ts";
import { setupStep, type SetupStep } from "./agentSetup.ts";
import { useIntervalRead } from "./useIntervalRead.ts";

const DETECT_EVERY_MS = 3000;

export interface AgentSetupOptions {
  agent: AgentCatalogRow;
  machineId?: string;
  initial?: SetupStep;
  onRow?: (row: AgentCatalogRow) => void;
}

const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

export function useAgentSetup({ agent, machineId = "local", initial = { kind: "idle" }, onRow }: AgentSetupOptions) {
  const [step, dispatch] = useReducer(setupStep, initial);

  useIntervalRead(step.kind === "installing" ? (signal) => fetchAgentCatalog(machineId, signal) : null, DETECT_EVERY_MS, (catalog) => {
    const row = catalog.agents.find((candidate) => candidate.id === agent.id);
    if (row) { onRow?.(row); dispatch({ type: "detected", row }); }
  }, `${machineId}:${agent.id}`);

  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const ask = (send: () => Promise<AgentTabStarted>, started: (tab: AgentTabStarted) => void): void => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    void send().then((tab) => { if (alive.current) started(tab); }, (error) => { if (alive.current) dispatch({ type: "failed", message: message(error) }); }).finally(() => {
      inFlight.current = false;
      if (alive.current) setPending(false);
    });
  };
  const install = () => ask(() => startAgentInstall(agent.id, machineId), (tab) => dispatch({ type: "install-started", tab }));
  return { step, dispatch, pending, install };
}
