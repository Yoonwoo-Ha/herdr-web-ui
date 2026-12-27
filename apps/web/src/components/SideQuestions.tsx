import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { ArrowUp, ChevronRight, CornerDownRight, Ellipsis, LoaderCircle, X } from "lucide-react";

import "./SideQuestions.css";

import { Markdown } from "./Markdown.tsx";
import { badgeClasses, UiBadge } from "./ui/Badge.tsx";
import { UiMenu, UiMenuContent, UiMenuItem, UiMenuTrigger } from "./ui/Menu.tsx";
import { cn } from "./ui/cn.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { PaneShownContext } from "../lib/paneSubmitContext.ts";
import { MAX_EXCHANGES, quotedSideAnswer, sideQuestions, type SideExchange, type SideQuestion } from "../lib/sideQuestions.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";

const ACTION_CLASS =
  "side-question-action py-[var(--space-half)] px-[var(--space-1)] border-0 rounded-sm bg-transparent text-text-dim text-meta cursor-pointer hover-fine:hover:bg-hover hover-fine:hover:text-text";
const ICON_ACTION_CLASS =
  "side-question-action is-icon inline-flex p-[var(--space-half)] border-0 rounded-sm bg-transparent text-text-dim text-meta cursor-pointer hover-fine:hover:bg-hover hover-fine:hover:text-text [&_svg]:w-[14px] [&_svg]:h-[14px]";

type T = ReturnType<typeof useT>;

const failure = (t: T, code: string | null | undefined): string => {
  switch (code) {
    case "side_question_unsupported": return t("This agent can't take side questions.");
    case "side_question_no_conversation": return t("There's no saved conversation to ask about yet.");
    case "side_question_busy": return t("Too many side questions at once. Try again in a moment.");
    case "side_question_timeout": return t("No answer came in time.");
    case "side_question_gone": return t("This side conversation was closed. Ask again with /btw.");
    case null: case undefined: return t("Couldn't reach this PC.");
    default: return t("The agent couldn't answer.");
  }
};

/**
 * The pane's side questions (`/btw`), pinned just above the message box as the Claude Code TUI pins its own /btw
 * answer above its prompt: the newest open as a small card, earlier ones folded into one-line chips that open again.
 * A card takes follow-ups in its side conversation until it is closed. Nothing here enters the conversation;
 * "Add to message" only puts the side conversation in the box, quoted, for the person to send. A device that only
 * watches (`readOnly`) reads, copies and closes, and asks nothing.
 */
export function SideQuestions({ paneId, readOnly = false, onAddToMessage }: { paneId: string; readOnly?: boolean; onAddToMessage: (text: string) => void }) {
  const machineId = useMachineId();
  const key = paneStorageId(machineId, paneId);
  const list = useSyncExternalStore(sideQuestions.subscribe, () => sideQuestions.read(key));
  const t = useT();
  if (list.length === 0) return null;
  const open = list.find((item) => !item.folded);
  const folded = list.filter((item) => item.folded);
  return <div className="side-questions flex flex-col gap-[var(--space-1)] mb-[var(--space-1)] min-w-0">
    {folded.length > 0 && <div className="side-question-chips flex flex-wrap gap-[var(--space-1)]">
      {folded.map((item) => {
        const question = item.exchanges[0]?.question ?? "";
        return <button key={item.id} type="button" className={cn("side-question-chip max-w-[min(100%,320px)]", badgeClasses("hover-fine:hover:bg-hover hover-fine:hover:text-text-strong", { tone: "accent", interactive: true }))} title={question}
          aria-label={t("Open side question: {question}", { question })} onClick={() => sideQuestions.open(key, item.id)}>
          <CornerDownRight aria-hidden="true" /><span className="side-question-chip-text overflow-hidden text-ellipsis whitespace-nowrap">{question}</span><ChevronRight aria-hidden="true" />
        </button>;
      })}
    </div>}
    {open && <SideQuestionCard key={open.id} item={open} readOnly={readOnly} onFold={() => sideQuestions.fold(key, open.id)} onClose={() => sideQuestions.close(key, open.id)}
      onFollow={(question) => sideQuestions.follow(key, open.id, question)} onAdd={() => onAddToMessage(quotedSideAnswer(open.exchanges))} />}
  </div>;
}

function Exchange({ exchange, t }: { exchange: SideExchange; t: T }) {
  return <div className="side-question-earlier flex flex-col gap-[2px] pl-[var(--space-2)] [border-left:var(--hairline)_solid_var(--border-strong)] text-text-dim text-xs [overflow-wrap:anywhere] [&>:last-child]:mb-0">
    <p className="side-question-text m-0 font-semibold text-text whitespace-pre-wrap [overflow-wrap:anywhere]">{exchange.question}</p>
    {exchange.state === "answered" && <Markdown>{exchange.answer ?? ""}</Markdown>}
    {exchange.state === "failed" && <p className="side-question-error flex items-center gap-[var(--space-1)] m-0 text-xs text-text-dim">{failure(t, exchange.error)}</p>}
  </div>;
}

function SideQuestionCard({ item, readOnly, onFold, onClose, onFollow, onAdd }: { item: SideQuestion; readOnly: boolean; onFold: () => void; onClose: () => void; onFollow: (question: string) => void; onAdd: () => void }) {
  const t = useT();
  const paneShown = useContext(PaneShownContext);
  const mobile = useMediaQuery("(max-width: 640px), (pointer: coarse)");
  const [more, setMore] = useState(false);
  const [long, setLong] = useState(false);
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const [reply, setReply] = useState("");
  const answer = useRef<HTMLDivElement>(null);
  const last = item.exchanges.at(-1)!;
  const earlier = item.exchanges.slice(0, -1);
  const answeredAny = item.exchanges.some((exchange) => exchange.state === "answered");
  const via = [...item.exchanges].reverse().find((exchange) => exchange.state === "answered")?.via;
  useEffect(() => { if (!paneShown) setMenu(false); }, [paneShown]);
  useLayoutEffect(() => {
    const shown = answer.current;
    if (shown && !more) setLong(shown.scrollHeight > shown.clientHeight + 1);
  }, [last.answer, more]);
  useLayoutEffect(() => { setMore(false); setCopied(false); }, [item.exchanges.length]);
  const copy = (): void => { void copyText(last.answer ?? "", answer.current).then((done) => setCopied(done)); };
  const send = (event: FormEvent): void => {
    event.preventDefault();
    const question = reply.trim();
    if (readOnly || !question || last.state === "asking") return;
    onFollow(question);
    setReply("");
  };
  return <section className="side-question flex flex-col gap-[var(--space-1-5)] max-h-[50dvh] overflow-y-auto pt-[var(--space-2)] px-[var(--space-3)] pb-[var(--space-2)] rounded-xl bg-surface-frame-panel border [border-width:var(--hairline)] border-border-hairline shadow-highlight text-text text-sm" aria-label={t("Side question")} data-state={last.state}>
    <div className="side-question-head flex items-center gap-[var(--space-1-5)] min-h-[var(--pointer-target)] text-meta text-text-dim">
      <UiBadge tone="accent" className="side-question-label"><CornerDownRight aria-hidden="true" />{t("Side question")}</UiBadge>
      {via === "summary" && <span className="side-question-via overflow-hidden text-ellipsis whitespace-nowrap" title={t("This agent's terminal could not take /btw now, so a new conversation was asked with a summary of this one.")}>· {t("Asked with a summary")}</span>}
      <span className="side-question-actions flex items-center gap-[var(--space-1)] ml-auto">
        {last.state === "asking" && <button type="button" className={ACTION_CLASS} onClick={onClose}>{t("Cancel")}</button>}
        {last.state !== "asking" && answeredAny && <>
          {last.state === "answered" && <button type="button" className={ACTION_CLASS} onClick={copy}>{copied ? t("Copied") : t("Copy")}</button>}
          {!mobile && <button type="button" className={ACTION_CLASS} disabled={readOnly} onClick={onAdd}>{t("Add to message")}</button>}
          <button type="button" className={ACTION_CLASS} onClick={onFold}>{t("Fold")}</button>
          {mobile && (
            <UiMenu open={menu && paneShown} onOpenChange={setMenu}>
              <UiMenuTrigger type="button" className={ICON_ACTION_CLASS} aria-label={t("More actions")} title={t("More actions")}>
                <Ellipsis aria-hidden="true" />
              </UiMenuTrigger>
              {menu && paneShown && (
                <UiMenuContent side="bottom" align="end" onBack={() => setMenu(false)} className="side-question-menu">
                  <UiMenuItem disabled={readOnly} onClick={() => { setMenu(false); onAdd(); }}>
                    {t("Add to message")}
                  </UiMenuItem>
                </UiMenuContent>
              )}
            </UiMenu>
          )}
        </>}
        {last.state !== "asking" && <button type="button" className={ICON_ACTION_CLASS} aria-label={t("Close")} title={t("Close")} onClick={onClose}><X aria-hidden="true" /></button>}
      </span>
    </div>
    {earlier.map((exchange, index) => <Exchange key={index} exchange={exchange} t={t} />)}
    <p className="side-question-text m-0 font-semibold text-text-strong whitespace-pre-wrap [overflow-wrap:anywhere]">{last.question}</p>
    {last.state === "asking" && <p className="side-question-progress flex items-center gap-[var(--space-1)] m-0 text-meta text-text-dim" role="status"><span className="side-question-spinner inline-flex flex-none w-[var(--icon-size-xs)] h-[var(--icon-size-xs)] [animation:side-question-spin_var(--dur-spin)_steps(8)_infinite] motion-reduce:animate-none" aria-hidden="true"><LoaderCircle className="w-full h-full" /></span>{t("Asking the agent…")}</p>}
    {last.state === "failed" && <p className="side-question-error flex items-center gap-[var(--space-1)] m-0 text-xs text-text-dim" role="alert">{failure(t, last.error)}</p>}
    {last.state === "answered" && <>
      <div ref={answer} className={cn("side-question-answer flex-none overflow-hidden [overflow-wrap:anywhere] [&>:first-child]:mt-0 [&>:last-child]:mb-0", more ? "is-more max-h-none" : "max-h-[calc(var(--fs-sm)*1.5*4)]")}><Markdown>{last.answer ?? ""}</Markdown></div>
      {long && !more && <button type="button" className="side-question-more self-start py-[2px] pr-[var(--space-1)] pl-0 border-0 rounded-sm bg-transparent text-text-dim text-xs cursor-pointer hover:bg-hover hover:text-text" onClick={() => setMore(true)}>{t("Show more")}</button>}
    </>}
    {item.thread && item.exchanges.length < MAX_EXCHANGES && <form className="side-question-reply flex items-center gap-[var(--space-1)] py-[2px] pr-[2px] pl-[var(--space-2)] [border:var(--hairline)_solid_var(--border)] rounded-sm bg-input focus-within:border-accent" onSubmit={send}>
      <input className="side-question-reply-text flex-1 min-w-0 border-0 bg-transparent text-text text-sm [@media(pointer:coarse)]:text-[length:var(--fs-input)] outline-none" value={reply} onChange={(event) => setReply(event.currentTarget.value)} placeholder={t("Ask a follow-up…")}
        aria-label={t("Ask a follow-up…")} maxLength={4000} enterKeyHint="send" disabled={readOnly} />
      <button type="submit" className={cn(ICON_ACTION_CLASS, "disabled:opacity-40 disabled:cursor-default")} aria-label={t("Send follow-up")} title={t("Send follow-up")} disabled={readOnly || last.state === "asking" || !reply.trim()}>
        <ArrowUp aria-hidden="true" />
      </button>
    </form>}
  </section>;
}
