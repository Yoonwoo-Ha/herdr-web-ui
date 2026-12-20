import { useEffect, useMemo, useState } from "react";
import type { AgentModels, AgentModelsMissing } from "../../../../packages/protocol/agent-models.ts";
import { launchCatalog } from "./launchModels.ts";
import { useMachineApi } from "./machineContext.tsx";
import { launchCapabilities, launchDefaults, type LaunchDefaultSettings, type LaunchSelection } from "./agentLaunchMode.ts";

type Listing = AgentModels | AgentModelsMissing | null;

/** The host caches discovery. Never start a CLI just because Settings search mounted a hidden page. */
export function useLaunchCatalog(agent: string, discover: boolean) {
  const enabled = discover && launchCapabilities(agent).model;
  const { fetchAgentModels } = useMachineApi();
  const [result, setResult] = useState<{ agent: string; source: typeof fetchAgentModels; list: Listing } | null>(null);
  useEffect(() => {
    setResult(null);
    if (!enabled) return;
    const abort = new AbortController();
    const receive = (list: Listing) => {
      if (!abort.signal.aborted) setResult({ agent, source: fetchAgentModels, list });
    };
    // Give the host its 15-second probe plus transport time. A stalled link falls back to CLI capabilities.
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(20_000)]);
    fetchAgentModels(agent, signal).then(receive, () => receive(null));
    return () => abort.abort();
  }, [agent, enabled, fetchAgentModels]);
  const loaded = enabled && result?.agent === agent && result.source === fetchAgentModels;
  const list = loaded ? result.list : null;
  const catalog = useMemo(() => launchCatalog(agent, typeof list === "string" ? null : list), [agent, list]);
  return { ...catalog, pending: enabled && !loaded, missing: typeof list === "string" ? list : null };
}

type Draft = { kind: string } & Partial<LaunchSelection>;

/** Only edits belong in state. Untouched fields continue to follow Settings while a dialog is open. */
export function useLaunchAgent(initial: () => string, settings: LaunchDefaultSettings, discover: boolean) {
  const [draft, setDraft] = useState<Draft>(() => ({ kind: initial() }));
  const { kind, ...edits } = draft;
  const catalog = useLaunchCatalog(kind, discover);
  const draftSelection = { ...launchDefaults(kind, settings), ...edits };
  // The form and its submit handler must see the same selection in the same render.
  // Only an explicit effort needs discovery. A launch without --effort can proceed immediately.
  const checkingEffort = catalog.pending && !!draftSelection.effort;
  const unsupported = !!draftSelection.effort && !catalog.effortsFor(draftSelection.model).some(({ id }) => id === draftSelection.effort);
  const selection = unsupported ? { ...draftSelection, effort: "" } : draftSelection;

  const reset = (agent: string) => setDraft({ kind: agent });
  const change = (patch: Partial<LaunchSelection>) => setDraft((current) =>
    current.kind === kind ? { ...current, ...(unsupported && { effort: "" }), ...patch } : current);
  function switchTo(current: Draft, next: string): Draft {
    if (next === current.kind) return current;
    // Keep an explicit level only when the next agent accepts it and has no saved preference.
    const effort = current.effort;
    // dsh-tui persists this beyond Ovis. Only an explicit choice on its own row may set it.
    if (effort && next !== "dsh-tui" && launchCapabilities(next).efforts.includes(effort) && !launchDefaults(next, settings).effort) {
      return { kind: next, effort };
    }
    return { kind: next };
  }
  const pick = (next: string) => setDraft((current) => switchTo(current, next));
  const keepAvailable = (agents: readonly { kind: string }[], fallback = "") => setDraft((current) => {
    if (!current.kind || agents.some((agent) => agent.kind === current.kind)) return current;
    return switchTo(current, agents.some((agent) => agent.kind === fallback) ? fallback : "");
  });
  return { kind, selection, catalog, checkingEffort, reset, pick, change, keepAvailable };
}
