import { useEffect, useRef, useState } from "react";
import { Check, Download, LoaderCircle, RotateCw } from "lucide-react";

import type { AgentCatalogRow } from "../../../../packages/protocol/agent-catalog.ts";
import { useT } from "../lib/i18n.ts";
import { INSTALL_GIVE_UP_MS, tileState } from "../lib/setupGuideFlow.ts";
import { useAgentSetup } from "../lib/useAgentSetup.ts";
import { usePageVisible } from "../lib/visibility.ts";
import { AgentMark } from "./AgentMark.tsx";
import "./AgentTile.css";

/** How long the read asked as the page shows again may take (fetchAgentCatalog ends it then) */
const LOOK_AGAIN_MS = 30_000;

export interface AgentTileProps {
  agent: AgentCatalogRow;
  has: boolean;
  picked?: boolean;
  locked?: boolean;
  machineId: string;
  onPick?: (agent: string) => void;
  onOpenTerminal: (paneId: string) => void;
  onRunning?: (agent: string, running: boolean) => void;
  onInstalled: (agent: string) => void;
  onError?: (agent: string, message: string | null) => void;
}

/**
 * Missing: its Install is the one tap (the user's consent): the official installer runs in a terminal tab (a tap on
 * the turning ring shows it) until the catalog lists the agent, then the tile is an installed one.
 */
export function AgentTile({ agent, has, picked = false, locked = false, machineId, onPick, onOpenTerminal, onRunning, onInstalled, onError }: AgentTileProps) {
  const t = useT();
  const started = useRef(false);
  const stop = useRef<() => void>(() => {});
  const [overdue, setOverdue] = useState(false);
  const turningSince = useRef(0);
  const { step, pending, install, dispatch } = useAgentSetup({ agent, machineId, onRow: (row) => {
    if (row.state.installed === true) { if (started.current) { onInstalled(agent.id); stop.current(); } }
    else if (Date.now() - turningSince.current >= INSTALL_GIVE_UP_MS) setOverdue(true);
  } });
  stop.current = () => dispatch({ type: "cancel" });
  const [attempt, setAttempt] = useState(0);
  const turning = pending || step.kind === "installing";
  const visible = usePageVisible();
  useEffect(() => { setOverdue(false); turningSince.current = Date.now(); }, [turning, attempt]);
  // nobody looks for the agent while the page is hidden: the install is not given up then, but by the first answer after its time (onRow), or here when none comes
  useEffect(() => {
    if (!turning || !visible) return;
    const timer = window.setTimeout(() => setOverdue(true), Math.max(turningSince.current + INSTALL_GIVE_UP_MS - Date.now(), LOOK_AGAIN_MS));
    return () => window.clearTimeout(timer);
  }, [turning, attempt, visible]);
  const state = tileState(has, step, pending, overdue ? INSTALL_GIVE_UP_MS : 0);
  const running = state === "installing" || pending;
  useEffect(() => { onRunning?.(agent.id, running); }, [running]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onRunning?.(agent.id, false), []); // eslint-disable-line react-hooks/exhaustive-deps
  const reason = state === "failed" && step.kind === "failed" ? step.message ?? t("It is on this PC, but it does not start. Install it again.") : state === "stuck" ? t("It took too long. Try again.") : null;
  useEffect(() => { onError?.(agent.id, reason === null ? null : t("{agent} did not install. {reason}", { agent: agent.name, reason })); }, [reason]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onError?.(agent.id, null), []); // eslint-disable-line react-hooks/exhaustive-deps
  const tile = useRef<HTMLLIElement>(null);
  const focused = useRef(false);
  useEffect(() => { if (state === "installed" && step.kind === "installing") stop.current(); }, [state, step.kind]);
  useEffect(() => {
    if (state !== "installed") return;
    if (!started.current) return;
    started.current = false;
    onInstalled(agent.id);
    if (focused.current && (document.activeElement === null || document.activeElement === document.body)) tile.current?.querySelector<HTMLElement>("button")?.focus();
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  const tap = (): void => {
    // the first request still unanswered: it may have started the installer, so no second one yet
    if (pending) return;
    started.current = true;
    setAttempt((count) => count + 1);
    if (step.kind === "installing") dispatch({ type: "cancel" });
    install();
  };
  const tab = step.kind === "installing" ? step.tab : null;
  const missingNote = state === "missing" && agent.state.installed === null ? t("Cannot check") : state === "missing" && agent.install === null ? t("Manual install") : null;
  const tileBase = "setup-tile flex items-center gap-[var(--space-2)] w-full min-h-[var(--touch-target)] py-[var(--space-2)] px-[var(--space-3)] border [border-width:var(--hairline)] border-border-hairline rounded-md bg-surface-frame-panel shadow-highlight text-text font-[inherit] text-left";
  const nameWrap = "setup-found-name flex flex-1 flex-wrap items-baseline gap-y-[var(--space-half)] gap-x-[var(--space-2)] min-w-0";
  const nameInstalled = "min-w-0 text-text-strong font-semibold leading-[var(--lh-tight)] [overflow-wrap:anywhere] max-[768px]:text-sm";
  const nameMissing = "min-w-0 text-text-dim font-medium leading-[var(--lh-tight)] [overflow-wrap:anywhere] max-[768px]:text-sm";
  return (
    <li ref={tile} onFocus={() => { focused.current = true; }} onBlur={(event) => { if (event.relatedTarget !== null) focused.current = false; }}>
      {state === "installed" ? (onPick === undefined ? (
        <div className={tileBase} data-agent={agent.id}>
          <AgentMark agent={agent.id} size={20} />
          <span className={nameWrap} title={agent.name}><strong className={nameInstalled}>{agent.name}</strong>{agent.state.version !== null && <span className="text-text-dim text-meta tabular-nums">{agent.state.version}</span>}</span>
        </div>
      ) : (
        <button type="button" className={`${tileBase} cursor-pointer hover-fine:hover:enabled:bg-hover aria-pressed:bg-accent-tint`} data-agent={agent.id} aria-pressed={picked} disabled={locked} onClick={() => onPick(agent.id)}>
          <AgentMark agent={agent.id} size={20} />
          <span className={nameWrap} title={agent.name}><strong className={nameInstalled}>{agent.name}</strong>{agent.state.version !== null && <span className="text-text-dim text-meta tabular-nums">{agent.state.version}</span>}</span>
          {picked && <Check className="flex-none w-[var(--icon-size-md)] h-[var(--icon-size-md)] text-accent" aria-hidden="true" />}
        </button>
      )) : (
        <div className={tileBase} data-agent={agent.id} data-missing="" data-state={state} aria-busy={state === "installing" || undefined}>
          <AgentMark agent={agent.id} size={20} />
          <span className={nameWrap} title={missingNote === null ? agent.name : agent.no_install ?? agent.name}><strong className={nameMissing}>{agent.name}</strong>{missingNote !== null && <span className="text-text-dim text-meta">{missingNote}</span>}</span>
          {(state !== "missing" || (agent.state.installed !== null && agent.install !== null)) && (
            <button type="button" className="btn setup-tile-install inline-flex flex-none items-center gap-[var(--space-1)] py-[var(--space-half)] px-[var(--space-2)] text-xs max-[768px]:min-w-[var(--touch-target)] max-[768px]:justify-center [&_svg]:w-[calc(var(--icon-size-sm)-var(--hairline))] [&_svg]:h-[calc(var(--icon-size-sm)-var(--hairline))]"
              aria-disabled={(state === "installing" && tab === null) || (state !== "installing" && pending) ? true : undefined}
              disabled={state !== "installing" && locked}
              aria-label={state === "installing" ? (tab === null ? t("Installing {agent}…", { agent: agent.name }) : t("Installing {agent}… Open terminal", { agent: agent.name })) : state === "missing" ? t("Install {agent}", { agent: agent.name }) : t("Try installing {agent} again", { agent: agent.name })}
              onClick={() => { if (state === "installing") { if (tab !== null) onOpenTerminal(tab.pane_id); return; } tap(); }}>
              {state === "installing" ? <span className="setup-spin inline-flex items-center justify-center motion-reduce:animate-none" aria-hidden="true"><LoaderCircle aria-hidden="true" /></span> : state === "missing" ? <Download aria-hidden="true" /> : <RotateCw aria-hidden="true" />}
              {state !== "installing" && <span className="setup-tile-install-label max-[768px]:sr-only">{state === "missing" ? t("Install") : t("Try again")}</span>}
            </button>
          )}
        </div>
      )}
    </li>
  );
}
