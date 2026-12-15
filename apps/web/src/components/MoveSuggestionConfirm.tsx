/**
 * The move suggestion's one-time confirm (MoveSuggestion.tsx): what moves and what stays behind, as the move's plan lists
 * them, what switching back does (for the desktop app's import: that herdr stays as it is), then the move's own start,
 * sent once.
 */
import { useId, useRef, useState, type MutableRefObject } from "react";
import { X } from "lucide-react";

import type { MovePlan, MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { fetchMovePlan, installHerdrCore, startMove } from "../lib/api.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { agentName, paneAgent, said, type MoveMode } from "../lib/runtimeMove.ts";
import { UiDialog, UiDialogBody, UiDialogFooter, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";

interface ConfirmProps {
  answer: MovePlanResponse;
  mode: MoveMode;
  /** held from the start's press until it fails: no second start, and no close, while it is on its way */
  sending: MutableRefObject<boolean>;
  /** the dialog while it is open, so the suggestion can tell whether it holds the focus */
  holder: MutableRefObject<HTMLDivElement | null>;
  onAnswer: () => void;
  onClose: () => void;
  onStarted: () => void;
}

export function MoveConfirm({ answer, mode, sending, holder, onAnswer, onClose, onStarted }: ConfirmProps) {
  const t = useT();
  const id = useId();
  const first = useRef<HTMLButtonElement>(null);
  const [current, setCurrent] = useState(answer);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const plan = current.available ? current.plan : null;
  const install = current.available ? null : current.install ?? null;

  const move = async (): Promise<void> => {
    // taken at once, before React draws the pending state: a second press, or a close, finds it held
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setError(null);
    onAnswer();
    try {
      let revision = plan?.revision;
      if (revision === undefined) {
        await installHerdrCore();
        const next = await fetchMovePlan();
        setCurrent(next);
        if (!next.available) throw new Error(t("herdr-core is installed, but the move is not offered yet. Try it from Settings → Runtime."));
        revision = next.plan.revision;
      }
      await startMove(revision);
      onStarted();
    } catch (reason: unknown) {
      setError(said(reason));
      sending.current = false;
      setPending(false);
      // a plan that changed meanwhile is refused: the next press names the one the server holds now
      void fetchMovePlan().then(setCurrent, () => {});
    }
  };

  return (
    <UiDialog
      open
      onClose={onClose}
      busy={pending}
      surfaceRef={holder}
      initialFocus={first}
      finalFocus={false}
      className="move-suggestion [@media(min-width:641px)]:w-[min(100%,480px)] focus:outline-none"
      aria-labelledby={`${id}-title`}
      data-testid="move-suggestion-confirm"
    >
      <UiDialogHeader>
        <UiDialogTitle id={`${id}-title`}>{mode === "import" ? t("Bring herdr's work into the app?") : t("Move to herdr-core?")}</UiDialogTitle>
        <button type="button" className="icon-button" aria-label={t("Close")} disabled={pending} onClick={onClose}><X aria-hidden="true" /></button>
      </UiDialogHeader>
      <UiDialogBody>
        <h3 className="move-suggestion-heading m-0 mb-1 text-text-strong text-sm font-semibold">{t("Moves")}</h3>
        <ul className="move-suggestion-list m-0 mb-3 ps-4 text-text text-sm">
          <li>{t("Workspaces, tabs and splits")}</li>
          {plan === null ? <li>{t("Your terminals and agents, recreated on herdr-core")}</li> : <PlanMoves t={t} plan={plan} mode={mode} />}
        </ul>
        <h3 className="move-suggestion-heading m-0 mb-1 text-text-strong text-sm font-semibold">{t("Stays behind")}</h3>
        <ul className="move-suggestion-list m-0 mb-3 ps-4 text-text text-sm">
          <li>{t("Scrollback (earlier output)")}</li>
          <li>{t("Programs running in a shell")}</li>
        </ul>
        {plan !== null && <PlanWait t={t} plan={plan} mode={mode} />}
        {install !== null && <p className="move-suggestion-note m-0 mb-2 text-text-dim text-xs">{t("First installs herdr-core {version} into ~/.local/bin.", { version: install.version })}</p>}
        <p className="move-suggestion-note m-0 mb-2 text-text-dim text-xs">{mode === "import"
          ? t("herdr keeps running as it is: its shells stay open there, and nothing switches. Agents you close in herdr for the import stay closed there.")
          : t("To go back, switch to herdr in Settings → Runtime. That changes which engine Ovis shows: it does not move terminals back or reopen the agents the move closed.")}</p>
        {error !== null && <p className="move-suggestion-error m-0 mt-2 text-status-blocked text-xs [overflow-wrap:anywhere]" role="alert">{error}</p>}
      </UiDialogBody>
      <UiDialogFooter>
        <button ref={first} type="button" className="btn" disabled={pending} onClick={onClose}>{t("Cancel")}</button>
        <button type="button" className="btn btn-primary" disabled={pending} aria-busy={pending} onClick={() => void move()}>{mode === "import" ? t("Bring it in") : t("Move to herdr-core")}</button>
      </UiDialogFooter>
    </UiDialog>
  );
}

/** the plan's terminals and agents, as the move recreates them */
function PlanMoves({ t, plan, mode }: { t: Translate; plan: MovePlan; mode: MoveMode }) {
  const shells = plan.panes.filter((pane) => paneAgent(pane) === null).length;
  const agents = [...new Set(plan.panes.flatMap((pane) => { const agent = paneAgent(pane); return agent === null ? [] : [agentName(agent)]; }))];
  return <>
    <li>{t("Terminals, as new shells in the same folders: {count}", { count: shells })}</li>
    {agents.length > 0 && <li>{mode === "import"
      ? t("Agents, once you close them in herdr, reopened in the app on the same conversation where Ovis can: {names}", { names: agents.join(", ") })
      : t("Agents, closed in herdr and reopened on herdr-core where Ovis can: {names}", { names: agents.join(", ") })}</li>}
  </>;
}

/** why the move would not go at once: busy panes (an agent waiting for you included), and input Ovis cannot see is empty */
function PlanWait({ t, plan, mode }: { t: Translate; plan: MovePlan; mode: MoveMode }) {
  const busy = plan.panes.some((pane) => pane.verdict.kind === "busy");
  const yours = plan.panes.some((pane) => pane.verdict.kind === "needs_you");
  if (!busy && !yours) return null;
  // the import types nothing into herdr: every agent there is the person's to close
  if (mode === "import") return <>
    {busy && <p className="move-suggestion-note m-0 mb-2 text-text-dim text-xs">{t("Agents at work and running commands in herdr: the import waits for them.")}</p>}
    {yours && <p className="move-suggestion-note m-0 mb-2 text-text-dim text-xs">{t("Close each agent in herdr yourself once it is done: the import then goes on and reopens its conversation in the app.")}</p>}
    <p className="move-suggestion-note m-0 mb-2 text-text-dim text-xs">{t("Settings → Runtime shows the wait.")}</p>
  </>;
  return <>
    {busy && <p className="move-suggestion-note m-0 mb-2 text-text-dim text-xs">{t("Agents at work or waiting for you, and running commands: the move waits for them.")}</p>}
    {yours && <p className="move-suggestion-note m-0 mb-2 text-text-dim text-xs">{t("Agents with input Ovis can't see is empty, or that Ovis can't close: clear or send the draft, or close the agent, and the move goes on.")}</p>}
    <p className="move-suggestion-note m-0 mb-2 text-text-dim text-xs">{t("Settings → Runtime shows the wait.")}</p>
  </>;
}
