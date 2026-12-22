import { createContext, useCallback, useContext, useRef, useState, useSyncExternalStore } from "react";
import { Check } from "lucide-react";

import { ASKS_PATH, type Ask } from "../../../../packages/protocol/ask.ts";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import { postJson } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { currentComposerTarget } from "../lib/liveSessions.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { useMachineSessions } from "../lib/machineSessionContext.tsx";
import { CHAT_OUTCOME_ACTION_CLS } from "./chatClasses.ts";
import { PROMPT_HEADER_CLASS, PROMPT_HINT_CLASS, PROMPT_OPTION_BASE } from "./PromptCard.tsx";
import { badgeClasses } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { frameClasses, framePanelClasses } from "./ui/Frame.tsx";
import { kbdClasses } from "./ui/Kbd.tsx";

const NONE: readonly Ask[] = [];

/** Whether this device shows Collies: only then is a question drawn, and an answer's turn as one line (ChatTurn). */
export const AsksOnContext = createContext(false);

/** The questions the PC last told, for every pane of it. */
function useAsks(): readonly Ask[] {
  const machineId = useMachineId();
  const sessions = useMachineSessions();
  const session = machineId && sessions ? sessions.peek(machineId) ?? null : null;
  const subscribe = useCallback((changed: () => void) => session
    ? session.on((message) => { if (message.type === "asks" || message.type === "features") changed(); })
    : () => {}, [session]);
  return useSyncExternalStore(subscribe, () => session?.asks ?? NONE);
}

/** An answer, on one quiet line, checked once it is on its way. The agent wrote both texts; a watching device is not told which answer it was. */
export function AskAnswerLine({ label, question, sent = true, children }: { label: string; question: string; sent?: boolean; children?: React.ReactNode }) {
  const t = useT();
  return <div className="chat-ask-answer flex flex-wrap items-center gap-[var(--space-2)] min-w-0 text-sm text-text-dim">
    {sent && <Check className="flex-none w-[var(--icon-size-sm)] h-[var(--icon-size-sm)]" aria-hidden="true" />}
    <span className="min-w-0 [overflow-wrap:anywhere]"><span className="text-text">{label || t("Answered")}</span> · {question}</span>
    {children}
  </div>;
}

/**
 * The questions this pane's Collie asks its person (packages/protocol/ask.ts), at the end of the conversation: a card drawn
 * as the agent's own question is (PromptCard) while one waits, then a line until the answer's own turn is in the transcript (`answered`, its ids). A device that only
 * watches, and a PC reached through this one, sees the question and its state: the host tells it no more (watchedAsk).
 */
export function AskCards({ paneId, interactive, answered, onOpenTerminal }: { paneId: string; interactive: boolean; answered: string; onOpenTerminal?: (() => void) | undefined }) {
  const t = useT();
  const machineId = useMachineId();
  const on = useContext(AsksOnContext);
  /** what the PC answered to the last press here: the connection that brings its news may be gone */
  const [told, setTold] = useState<Ask | null>(null);
  const asks = useAsks().filter((ask) => on && ask.from === paneId).map((ask) => told?.id === ask.id && told.rev > ask.rev ? told : ask);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** the asks this view saw before their answer arrived: an older one's turn may only be further up than what is loaded */
  const seen = useRef(new Set<string>());
  /** the ones whose answer's turn was loaded once: newer turns push it to an earlier page */
  const arrived = useRef(new Set<string>());
  for (const ask of asks) {
    if (ask.state === "open" || ask.state === "sending") seen.current.add(ask.id);
    if (answered.includes(ask.id)) arrived.current.add(ask.id);
  }
  const shown = asks.filter((ask) => ask.state === "open" || ask.state === "undelivered"
    || ((ask.state === "sending" || ask.state === "unknown" || (ask.state === "delivered" && seen.current.has(ask.id))) && !arrived.current.has(ask.id)));
  if (shown.length === 0) return null;
  const drives = interactive && machineId === LOCAL_MACHINE;
  const change = async (ask: Ask, action: "answer" | "send" | "withdraw", body: object): Promise<void> => {
    setBusy(ask.id);
    setFailed(null);
    try { setTold(await postJson<Ask>(`${ASKS_PATH}/${action}`, { id: ask.id, ...body })); }
    catch (error) { setFailed(error instanceof Error && error.message ? error.message : t("Could not send the answer")); }
    finally { setBusy(null); }
  };
  return <>
    {shown.map((ask) => {
      const label = ask.choice === undefined ? "" : ask.choices[ask.choice]?.label ?? "";
      if (ask.state !== "open") return <div key={ask.id} className="my-[var(--space-1)] flex flex-col min-w-0" role="status">
        <AskAnswerLine label={label} question={ask.question} sent={ask.state === "sending" || ask.state === "delivered"} />
        {ask.state === "undelivered" && <div className="text-sm">
          <span className="text-status-blocked">{ask.reason === "conversation_changed" ? t("The conversation changed, so nothing was sent") : t("Not delivered yet")}</span>
          {drives && <div className="flex flex-wrap items-center gap-x-[var(--space-3)] -ms-[var(--space-1)]">
            <button type="button" className={CHAT_OUTCOME_ACTION_CLS} disabled={busy === ask.id} onClick={() => void change(ask, "send", { rev: ask.rev, target: currentComposerTarget(paneId, LOCAL_MACHINE) ?? undefined })}>
              {ask.reason === "conversation_changed" ? t("Send to this conversation") : t("Send again")}</button>
            <button type="button" className={CHAT_OUTCOME_ACTION_CLS} disabled={busy === ask.id} onClick={() => void change(ask, "withdraw", {})}>{t("Not needed")}</button>
          </div>}
        </div>}
        {ask.state === "unknown" && <div className="flex flex-wrap items-center gap-x-[var(--space-3)] text-sm">
          <span className="text-status-blocked">{t("It may not have arrived")}</span>
          {onOpenTerminal && <button type="button" className={CHAT_OUTCOME_ACTION_CLS} onClick={onOpenTerminal}>{t("Open Terminal")}</button>}
        </div>}
      </div>;
      return <section key={ask.id} aria-label={ask.question} data-ask={ask.id}
        className={cn("chat-ask w-full my-[var(--space-1)]", frameClasses("[&.chat-ask]:p-[var(--space-2)] [&.chat-ask]:gap-[var(--space-2)] border [border-width:var(--hairline)] border-border-hairline-active bg-clip-padding shadow-card", { radius: "xl" }))}>
        <header className={PROMPT_HEADER_CLASS}><h2>{ask.question}</h2></header>
        {ask.why !== undefined && <p className={PROMPT_HINT_CLASS}>{ask.why}</p>}
        {drives && ask.choices.length > 0 && <div className={framePanelClasses("flex-none flex flex-col overflow-hidden", { radius: "xl" })}>
          {ask.choices.map((choice, index) => <button type="button" key={choice.label} disabled={busy === ask.id} onClick={() => void change(ask, "answer", { rev: ask.rev, choice: index })}
            className={cn(PROMPT_OPTION_BASE, index === 0 ? "border-t-0" : "border-t [border-top-width:var(--hairline)] border-t-border-hairline",
              busy === ask.id ? "bg-transparent text-text-dim cursor-default" : "bg-transparent text-text-strong cursor-pointer hover-fine:hover:bg-hover")}>
            <span className={kbdClasses("flex-none min-w-[var(--space-5)] text-center text-2xs")} aria-hidden="true">{index + 1}</span>
            <span className="flex-auto min-w-0 flex items-baseline flex-wrap gap-x-[var(--space-2)] gap-y-[var(--space-1)] font-medium">
              <span className="chat-ask-label min-w-0 [overflow-wrap:anywhere]">{choice.label}</span>
              {index === 0 && <span className={badgeClasses(undefined, { tone: "accent" })}>{t("Recommended")}</span>}
            </span>
          </button>)}
        </div>}
      </section>;
    })}
    {failed && <p className="m-0 py-[var(--space-1)] text-sm text-status-blocked" role="alert">{failed}</p>}
  </>;
}
