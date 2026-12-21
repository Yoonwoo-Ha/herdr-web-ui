import { useState, type ReactNode } from "react";
import { Check } from "lucide-react";

import type { MoveLeft, MovePane, MovePlan, MoveReadinessCode, MoveStatus, MoveStopAllOffer, MoveStopping } from "../../../../packages/protocol/runtime-move.ts";
import type { Translate } from "../lib/i18n.ts";
import { agentName, blockingPanes, moveReasonText, moveStepText, moveWhyText, paneAgent, paneTitle, tabPaneIds, verdictTag, type MoveMode } from "../lib/runtimeMove.ts";
import { UiBadge, type BadgeTone } from "./ui/Badge.tsx";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";
import { UiMeterBar } from "./ui/Meter.tsx";

const STEPS = ["ending_agents", "building", "starting_agents", "switching"] as const;
/** an import builds on the core the app already serves: nothing switches */
const IMPORT_STEPS: readonly (typeof STEPS)[number][] = STEPS.filter((step) => step !== "switching");

const TAG_BADGE_TONE: Record<"ok" | "plain" | "warn" | "wait" | "you", BadgeTone> = {
  ok: "success",
  plain: "neutral",
  warn: "warning",
  wait: "info",
  you: "danger",
};

const PANE_CLASS =
  "runtime-move-pane flex items-center justify-between gap-3 min-h-[var(--control-h)] px-[var(--space-3)] py-[var(--space-2)] [@media(max-width:480px)]:flex-wrap [&>.btn]:flex-none";

const NOTE_CLASS = "runtime-move-note m-0 mt-3 first:mt-0 first:mb-3 text-text-dim text-meta";

function readinessText(t: Translate, code: MoveReadinessCode): string {
  switch (code) {
    case "active_panes": return t("Some panes are still busy. The move waits until they are done.");
    case "agent_needs_you": return t("Some agents need your attention before they can move.");
    case "scrollback_not_moved": return t("Scrollback and programs running in shells do not come along.");
    case "pane_history_controls_change": return t("On herdr-core, each device searches, scrolls and selects its own copy of the terminal output.");
    case "herdr_plugins_unavailable": return t("herdr plugins are not carried into herdr-core.");
    case "agent_status_may_be_less_detailed": return t("Some agents may show “Status unknown” until they report their state.");
    case "fresh_start": return t("Agents marked Start new will lose their current context. Continue only if you want a new conversation.");
    case "session_not_reopened": return t("Some earlier conversations cannot reopen automatically. Check the marked shells first.");
    case "home_folder": return t("Missing folders will open in your home directory.");
    default: return t("Update Ovis to review this change before moving.");
  }
}

function ReadinessNotice({ t, plan }: { t: Translate; plan: MovePlan }) {
  const readiness = plan.readiness;
  if (!readiness) return null;
  const warnings = readiness.warnings.filter((code) => code !== "scrollback_not_moved");
  return (
    <>
      {readiness.blockers.length > 0 && (
        <UiFrame className="mb-3 bg-danger-tint text-danger-text" role="alert">
          <UiFramePanel className="px-[var(--space-3)] py-[var(--space-2)]">
            <ul className="m-0 p-0 list-disc list-inside text-sm">
              {readiness.blockers.map((code) => <li key={code}>{readinessText(t, code)}</li>)}
            </ul>
          </UiFramePanel>
        </UiFrame>
      )}
      {warnings.length > 0 && (
        <UiFrame className="mb-3">
          <UiFramePanel className="px-[var(--space-3)] py-[var(--space-2)]">
            <ul className="m-0 p-0 list-disc list-inside text-text-dim text-meta">
              {warnings.map((code) => <li key={code}>{readinessText(t, code)}</li>)}
            </ul>
          </UiFramePanel>
        </UiFrame>
      )}
    </>
  );
}

function PaneLine({ t, pane, action }: { t: Translate; pane: MovePane; action?: ReactNode }) {
  const tag = pane.verdict.kind === "shell" && pane.conversation
    ? { text: t("Shell only (conversation stays behind)"), tone: "warn" as const }
    : pane.verdict.kind === "shell" && pane.cwd === null ? { text: t("New shell at home"), tone: "warn" as const } : verdictTag(t, pane.verdict);
  return (
    <>
      <span className="runtime-move-pane-text flex flex-auto flex-col gap-[var(--space-half)] min-w-0 [@media(max-width:480px)]:basis-full">
        <span className="runtime-move-pane-name overflow-hidden text-text-strong text-sm text-ellipsis whitespace-nowrap">{paneTitle(t, pane)}</span>
        <span className="runtime-move-cwd overflow-hidden text-text-dim font-mono text-meta text-ellipsis whitespace-nowrap">{pane.cwd ?? t("Home directory")}</span>
      </span>
      <UiBadge tone={TAG_BADGE_TONE[tag.tone]} radius="sm" className="runtime-move-tag" data-tone={tag.tone}>{tag.text}</UiBadge>
      {action}
    </>
  );
}

interface WaitActions {
  stopping: readonly MoveStopping[];
  pending: boolean;
  /** null: the desktop app's import, which ends nothing in herdr */
  onStop: ((pane: MovePane, force: boolean) => void) | null;
  onOpenPane: ((paneId: string) => void) | null;
}

/** An agent is never ended from here: its pane opens, and the person ends it there. */
function PaneAction({ t, pane, stopping, pending, onStop, onOpenPane }: WaitActions & { t: Translate; pane: MovePane }) {
  const { verdict } = pane;
  if (verdict.kind === "busy" && verdict.reason === "command_running") {
    if (onStop === null) return null;
    const tried = stopping.find((entry) => entry.pane_id === pane.pane_id);
    if (tried?.force) return <button type="button" className="btn btn-danger" disabled={pending} onClick={() => onStop(pane, true)}>{t("Force end")}</button>;
    if (tried) return <button type="button" className="btn" disabled>{t("Ending…")}</button>;
    return <button type="button" className="btn" disabled={pending} onClick={() => onStop(pane, false)}>{t("End")}</button>;
  }
  if (paneAgent(pane) === null || onOpenPane === null) return null;
  return <button type="button" className="btn" onClick={() => onOpenPane(pane.pane_id)}>{t("Open the agent's pane")}</button>;
}

/** Consent applies to the displayed revision only, including after an installation or a poll. */
export function useFreshStartReview(t: Translate, plan: MovePlan | null, mode: MoveMode) {
  const [accepted, setAccepted] = useState<string | null>(null);
  const revision = mode === "move" && plan?.panes.some(pane => pane.verdict.kind === "fresh") ? plan.revision : null;
  if (accepted !== null && revision !== accepted) setAccepted(null);
  return {
    pending: revision !== null && accepted !== revision,
    notice: revision !== null && <label className="flex items-start gap-2 mt-3 text-sm text-text-strong">
      <input type="checkbox" checked={accepted === revision} onChange={event => setAccepted(event.target.checked ? revision : null)} />
      {t("I agree to start new conversations for the agents marked as starting new.")}
    </label>,
  };
}

export function PlanView({ t, plan, leadId }: { t: Translate; plan: MovePlan; leadId: string }) {
  const byId = new Map(plan.panes.map((pane) => [pane.pane_id, pane]));
  return (
    <>
      <ReadinessNotice t={t} plan={plan} />
      <p className={NOTE_CLASS} id={leadId}>{t("Scrollback and programs running in shells do not come along. herdr itself stays as it is.")} {t("Each pane opens a new shell from your login profile: variables set by hand in a pane stay behind.")}</p>
      <ul className="runtime-move-tree m-0 p-0 list-none [&_ul]:m-0 [&_ul]:p-0 [&_ul]:list-none [&>li+li]:mt-3">
        {plan.workspaces.map((workspace) => (
          <li key={workspace.workspace_id}>
            <UiFrame>
              <span className="runtime-move-workspace block px-[var(--space-2)] py-[var(--space-1)] text-text-strong text-sm font-semibold">{workspace.name}</span>
              <UiFramePanel className="overflow-hidden">
                <ul className="divide-y divide-border-hairline">
                  {workspace.tabs.map((tab) => (
                    <li key={tab.tab_id}>
                      <span className="runtime-move-tab block px-[var(--space-3)] pt-[var(--space-2)] pb-[var(--space-1)] text-text-dim text-meta font-medium">{tab.name}</span>
                      <ul className="divide-y divide-border-hairline">
                        {tabPaneIds(tab.root).flatMap((paneId) => { const pane = byId.get(paneId); return pane ? [<li key={paneId} className={PANE_CLASS}><PaneLine t={t} pane={pane} /></li>] : []; })}
                      </ul>
                    </li>
                  ))}
                </ul>
              </UiFramePanel>
            </UiFrame>
          </li>
        ))}
      </ul>
    </>
  );
}

export function WaitingView({ t, plan, leadId, confirming, mode, ...actions }: WaitActions & { t: Translate; plan: MovePlan; leadId: string; confirming: MoveStopAllOffer["panes"] | null; mode: MoveMode }) {
  const held = blockingPanes(plan);
  return (
    <>
      <p className="runtime-move-lead m-0 mb-3 text-text-strong text-sm" id={leadId} role="status">{held.length === 1 ? t("One pane is at work. Everything moves at once when it is done.") : t("{n} panes are at work. Everything moves at once when they are done.", { n: held.length })}</p>
      <UiFrame>
        <UiFramePanel className="overflow-hidden">
          <ul className="runtime-move-list m-0 p-0 list-none divide-y divide-border-hairline">
            {held.map((pane) => <li key={pane.pane_id} className={PANE_CLASS}><PaneLine t={t} pane={pane} action={<PaneAction t={t} pane={pane} {...actions} />} /></li>)}
          </ul>
        </UiFramePanel>
      </UiFrame>
      {confirming === null
        ? <p className={NOTE_CLASS}>{mode === "import" ? t("End each command and close each agent marked above in herdr yourself; the import goes on by itself once nothing runs there.") : t("End an agent marked above yourself; the move goes on by itself once nothing runs.")}</p>
        : <div className="runtime-move-confirm m-0 mt-2 py-2 px-3 rounded-md bg-danger-tint text-danger-text text-sm" role="alert">
            {confirming.length === 1 ? t("Ends 1 running command. Unsaved work may be lost.") : t("Ends {n} running commands. Unsaved work may be lost.", { n: confirming.length })}
            {/* each pane the server's token covers, which may differ from the last poll's rows: its command and where */}
            <ul className="runtime-move-confirm-list m-0 mt-1 p-0 list-none font-mono text-meta [overflow-wrap:anywhere]">
              {confirming.map((covered) => {
                const pane = plan.panes.find((entry) => entry.pane_id === covered.pane_id);
                const where = pane?.name ?? pane?.cwd ?? null;
                return <li key={covered.pane_id}>{where === null ? covered.command : `${covered.command} · ${where}`}</li>;
              })}
            </ul>
          </div>}
    </>
  );
}

export function MovingView({ t, status, leadId, mode }: { t: Translate; status: Extract<MoveStatus, { state: "moving" }>; leadId: string; mode: MoveMode }) {
  const steps: readonly (typeof STEPS)[number][] = mode === "import" ? IMPORT_STEPS : STEPS;
  const at = steps.indexOf(status.step);
  return (
    <UiFrame>
      <UiFramePanel className="overflow-hidden">
        <ol className="runtime-move-steps flex flex-col m-0 p-0 list-none divide-y divide-border-hairline" id={leadId} aria-live="polite">
          {steps.map((step, index) => {
            const state = index < at ? "done" : index === at ? "now" : "later";
            return (
              <li key={step} className="flex flex-col gap-[var(--space-1-5)] px-[var(--space-3)] py-[var(--space-2)] text-text-dim text-sm data-[state=now]:text-text-strong data-[state=now]:font-medium" data-state={state}>
                <div className="flex items-center gap-[var(--space-2)] min-h-[var(--pointer-target)]">
                  <span className="runtime-move-mark inline-flex flex-none items-center justify-center w-[var(--icon-size-md)] h-[var(--icon-size-md)] text-status-done [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]" aria-hidden="true">
                    {state === "done" ? <Check /> : <span className={`block w-[var(--dot-size)] h-[var(--dot-size)] rounded-pill ${state === "now" ? "bg-status-working" : "bg-border-strong"}`} />}
                  </span>
                  <span>{moveStepText(t, step, mode)}</span>
                  {state === "now" && <span className="runtime-move-count ml-auto text-text-dim font-mono text-meta tabular-nums">{status.done}/{status.total}</span>}
                </div>
                {state === "now" && status.total > 0 && (
                  <UiMeterBar value={status.done} max={status.total} size="xs" tone="working" className="ms-[calc(var(--icon-size-md)+var(--space-2))] w-auto" />
                )}
              </li>
            );
          })}
        </ol>
      </UiFramePanel>
    </UiFrame>
  );
}

/**
 * What the server found of an interrupted move's agent (its `why`), the group it is listed in: an ended one it offers to
 * reopen apart from the other ended ones, anything it did not check as unknown, a reopen whose start was never confirmed
 * on its own (it may run in herdr now), and a reopen that failed with its reason.
 */
const GROUPS = { herdr_core_copy_ended: "ended", running_on_herdr_core: "running", herdr_core_unknown: "unknown", unchecked: "unknown", reopened: "reopened", reopen_unconfirmed: "unconfirmed" } as const;
type Group = (typeof GROUPS)[keyof typeof GROUPS] | "reopenable" | "other";
const ORDER: readonly Group[] = ["reopenable", "ended", "running", "unknown", "reopened", "unconfirmed", "other"];

function PaneList({ t, items, byId, why }: { t: Translate; items: MoveLeft[]; byId: ReadonlyMap<string, MovePane>; why: boolean }) {
  return (
    <ul className="runtime-move-list m-0 p-0 list-none divide-y divide-border-hairline">
      {items.map((item) => {
        // the agent the move ended or started there, under the name the person gave its pane: the pane itself may show a
        // shell by now
        const name = byId.get(item.pane_id)?.name ?? null;
        return (
          <li key={item.pane_id} className={PANE_CLASS}>
            <span className="runtime-move-pane-text flex flex-auto flex-col gap-[var(--space-half)] min-w-0 [@media(max-width:480px)]:basis-full">
              <span className="runtime-move-pane-name overflow-hidden text-text-strong text-sm text-ellipsis whitespace-nowrap">{name ?? agentName(item.agent)}</span>
              {why && <span className="runtime-move-why text-text-dim text-meta [overflow-wrap:anywhere]">{moveWhyText(t, item.why)}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** what the move or import started may still run, its rollback not having confirmed it gone */
function Uncleared({ t, mode }: { t: Translate; mode: MoveMode }) {
  return <p className={NOTE_CLASS}>{mode === "import" ? t("Some terminals the import started in the app may still run.") : t("Some terminals the move started on herdr-core may still run.")}</p>;
}

export function ResultView({ t, plan, status, leadId, mode }: { t: Translate; plan: MovePlan; status: Extract<MoveStatus, { state: "rolled_back" | "interrupted" }>; leadId: string; mode: MoveMode }) {
  const byId = new Map(plan.panes.map((pane) => [pane.pane_id, pane]));
  if (status.state === "rolled_back") {
    return (
      <>
        <p className="runtime-move-lead m-0 mb-3 text-text-strong text-sm" id={leadId} role="status">{t("Could not move. Ovis put back what it could; anything it could not is listed below.")}</p>
        <p className="runtime-move-reason m-0 text-text text-sm [overflow-wrap:anywhere]">{moveReasonText(t, status.reason, mode)}</p>
        {status.left.length > 0 && (
          <UiFrame className="mt-3">
            <p className="runtime-move-note m-0 px-[var(--space-2)] py-[var(--space-1)] text-text-dim text-meta">{t("Not reopened in herdr:")}</p>
            <UiFramePanel className="overflow-hidden">
              <PaneList t={t} items={status.left} byId={byId} why />
            </UiFramePanel>
          </UiFrame>
        )}
        {status.uncleared === true && <Uncleared t={t} mode={mode} />}
      </>
    );
  }
  const offered = new Set(status.reopen?.panes ?? []);
  const groupOf = (item: MoveLeft): Group => {
    const group = (GROUPS as Record<string, Group>)[item.why] ?? "other";
    return group === "ended" && offered.has(item.pane_id) ? "reopenable" : group;
  };
  const heading: Record<Group, string> = {
    reopenable: t("Their copy on herdr-core has ended, and no herdr pane holds their conversation. Ovis can reopen these in their own panes:"),
    ended: t("Their copy on herdr-core has ended:"),
    running: status.reason === "core_taken" ? t("Still running on herdr-core, which another Ovis now serves:") : t("Still running on herdr-core:"),
    unknown: mode === "import" ? t("Ovis could not check whether these run in the app.") : t("Ovis could not check whether these still run on herdr-core."),
    reopened: t("Reopened in herdr:"),
    unconfirmed: t("Ovis began reopening these in herdr and could not confirm it. Check each one's herdr pane before you start it yourself:"),
    other: t("Not reopened in herdr:"),
  };
  return (
    <>
      <p className="runtime-move-reason m-0 text-text text-sm [overflow-wrap:anywhere]" id={leadId} role="status">{moveReasonText(t, status.reason, mode)}</p>
      {ORDER.map((group) => {
        const items = status.left.filter((item) => groupOf(item) === group);
        return items.length === 0 ? null : (
          <UiFrame key={group} className="runtime-move-group mt-3" data-group={group}>
            <p className="runtime-move-note m-0 px-[var(--space-2)] py-[var(--space-1)] text-text-dim text-meta">{heading[group]}</p>
            <UiFramePanel className="overflow-hidden">
              <PaneList t={t} items={items} byId={byId} why={group === "other"} />
            </UiFramePanel>
          </UiFrame>
        );
      })}
      {status.uncleared === true && <Uncleared t={t} mode={mode} />}
      <p className={NOTE_CLASS}>{mode === "import" ? t("Agents that reopened in the app run there. To go on with an ended conversation, reopen it from herdr yourself.") : t("To reach the agents still running, open the Ovis that serves herdr-core. To go on with an ended conversation, reopen it from herdr yourself.")}</p>
    </>
  );
}
