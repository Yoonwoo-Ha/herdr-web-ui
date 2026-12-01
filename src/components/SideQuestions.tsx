import { useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { ArrowUp, ChevronRight, CornerDownRight, Ellipsis, LoaderCircle, X } from "lucide-react";

import "./SideQuestions.css";

import { Markdown } from "./Markdown.tsx";
import { paneStorageId } from "../../shared/machines.ts";
import { copyText } from "../lib/clipboard.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { MAX_EXCHANGES, quotedSideAnswer, sideQuestions, type SideExchange, type SideQuestion } from "../lib/sideQuestions.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";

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
  return <div className="side-questions">
    {folded.length > 0 && <div className="side-question-chips">
      {folded.map((item) => {
        const question = item.exchanges[0]?.question ?? "";
        return <button key={item.id} type="button" className="side-question-chip" title={question}
          aria-label={t("Open side question: {question}", { question })} onClick={() => sideQuestions.open(key, item.id)}>
          <CornerDownRight aria-hidden="true" /><span className="side-question-chip-text">{question}</span><ChevronRight aria-hidden="true" />
        </button>;
      })}
    </div>}
    {open && <SideQuestionCard key={open.id} item={open} readOnly={readOnly} onFold={() => sideQuestions.fold(key, open.id)} onClose={() => sideQuestions.close(key, open.id)}
      onFollow={(question) => sideQuestions.follow(key, open.id, question)} onAdd={() => onAddToMessage(quotedSideAnswer(open.exchanges))} />}
  </div>;
}

function Exchange({ exchange, t }: { exchange: SideExchange; t: T }) {
  return <div className="side-question-earlier">
    <p className="side-question-text">{exchange.question}</p>
    {exchange.state === "answered" && <Markdown>{exchange.answer ?? ""}</Markdown>}
    {exchange.state === "failed" && <p className="side-question-error">{failure(t, exchange.error)}</p>}
  </div>;
}

function SideQuestionCard({ item, readOnly, onFold, onClose, onFollow, onAdd }: { item: SideQuestion; readOnly: boolean; onFold: () => void; onClose: () => void; onFollow: (question: string) => void; onAdd: () => void }) {
  const t = useT();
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
  const add = <button type="button" className="side-question-action" disabled={readOnly} onClick={() => { setMenu(false); onAdd(); }}>{t("Add to message")}</button>;
  return <section className="side-question" aria-label={t("Side question")} data-state={last.state}>
    <div className="side-question-head">
      <span className="side-question-label"><CornerDownRight aria-hidden="true" />{t("Side question")}</span>
      {via === "summary" && <span className="side-question-via" title={t("This agent's terminal could not take /btw now, so a new conversation was asked with a summary of this one.")}>· {t("Asked with a summary")}</span>}
      <span className="side-question-actions">
        {last.state === "asking" && <button type="button" className="side-question-action" onClick={onClose}>{t("Cancel")}</button>}
        {last.state !== "asking" && answeredAny && <>
          {last.state === "answered" && <button type="button" className="side-question-action" onClick={copy}>{copied ? t("Copied") : t("Copy")}</button>}
          {!mobile && add}
          <button type="button" className="side-question-action" onClick={onFold}>{t("Fold")}</button>
          {mobile && <button type="button" className="side-question-action is-icon" aria-label={t("More actions")} title={t("More actions")} aria-expanded={menu} onClick={() => setMenu(!menu)}><Ellipsis aria-hidden="true" /></button>}
        </>}
        {last.state !== "asking" && <button type="button" className="side-question-action is-icon" aria-label={t("Close")} title={t("Close")} onClick={onClose}><X aria-hidden="true" /></button>}
      </span>
    </div>
    {mobile && menu && answeredAny && <div className="side-question-menu">{add}</div>}
    {earlier.map((exchange, index) => <Exchange key={index} exchange={exchange} t={t} />)}
    <p className="side-question-text">{last.question}</p>
    {last.state === "asking" && <p className="side-question-progress" role="status"><LoaderCircle className="side-question-spinner" aria-hidden="true" />{t("Asking the agent…")}</p>}
    {last.state === "failed" && <p className="side-question-error" role="alert">{failure(t, last.error)}</p>}
    {last.state === "answered" && <>
      <div ref={answer} className={`side-question-answer${more ? " is-more" : ""}`}><Markdown>{last.answer ?? ""}</Markdown></div>
      {long && !more && <button type="button" className="side-question-more" onClick={() => setMore(true)}>{t("Show more")}</button>}
    </>}
    {item.thread && item.exchanges.length < MAX_EXCHANGES && <form className="side-question-reply" onSubmit={send}>
      <input className="side-question-reply-text" value={reply} onChange={(event) => setReply(event.currentTarget.value)} placeholder={t("Ask a follow-up…")}
        aria-label={t("Ask a follow-up…")} maxLength={4000} enterKeyHint="send" disabled={readOnly} />
      <button type="submit" className="side-question-action is-icon" aria-label={t("Send follow-up")} title={t("Send follow-up")} disabled={readOnly || last.state === "asking" || !reply.trim()}>
        <ArrowUp aria-hidden="true" />
      </button>
    </form>}
  </section>;
}
