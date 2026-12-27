/**
 * The one suggestion to move this PC from herdr to herdr-core: a line in the notice stack, shown while the move (or the
 * install before it) is offered, nobody answered it on this PC, no move was journaled here and nothing of a move is
 * going on. Only on the PC's own app in a browser, never on a PC reached through the hosted shell. The answer (Not now, closing the line, or the confirm's end either way) is a marker the PC keeps
 * (POST /api/runtime/move-suggestion), sent until the PC takes it; Settings → Runtime keeps the move. Move… asks once
 * what moves and what does not, then starts the move through its own API, once, and hands the rest (a wait for busy
 * panes, the progress) to Settings → Runtime.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

import "./LanExposureNotice.css";

import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { MovePlanResponse, MoveSuggestionFacts } from "../../../../packages/protocol/runtime-move.ts";
import { answerMoveSuggestion, fetchMovePlan, fetchMoveSuggestion } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { useShownCount } from "../lib/usageCounters.ts";
import { answerPending, holdAnswer } from "../lib/moveAnswer.ts";
import { shellMode } from "../../../../next/bridge/lib/shellMode.ts";
import { controlAfter } from "../lib/useFocusTrap.ts";
import { usePageVisible } from "../lib/visibility.ts";
import { MoveConfirm } from "./MoveSuggestionConfirm.tsx";

/** a confirm open here reads the PC's answer this often, so one another device gave closes it */
const POLL_MS = 2000;
/** a line shown reads the PC again this often while the page shows, so a move or an answer from another device takes it away */
const SHOWN_READ_MS = 10_000;
/** an answer the PC did not take is sent again after this */
const RESEND_MS = 5000;
/** one sending of the answer is given up after this, and sent again */
const ATTEMPT_MS = 10_000;

/** offered here, never answered or journaled on this PC, and untouched: no move waits, runs or ended, no earlier move's terminals left */
function suggested(answer: MovePlanResponse, facts: MoveSuggestionFacts): boolean {
  if (facts.answered || facts.tried || answer.status.state !== "idle") return false;
  return answer.available ? answer.previous === undefined : answer.install !== undefined;
}

/** what the suggestion made of the server's answers, marked on the body for the tests: off (not asked), asking, none, shown, confirming */
type Phase = "off" | "asking" | "none" | "shown" | "confirming";

/**
 * `enabled`: this page drives the PC that served it, that PC is the one in view, and nothing more pressing is on screen.
 * `pc`: that PC's relay id, or "" on one with none, whose own origin is then the scope (the hosted shell, the one origin
 * serving several PCs, never asks).
 */
export function MoveSuggestion({ enabled, pc, onStarted }: { enabled: boolean; pc: string; onStarted: () => void }) {
  const t = useT();
  // the answer this page owes its PC: the page's own state sends it; session storage is only a reload's copy
  const [pending, setPending] = useState(() => answerPending(pc));
  const [answered, setAnswered] = useState(pending);
  const [resend, setResend] = useState(0);
  const pcNow = useRef(pc);
  pcNow.current = pc;
  const [read, setRead] = useState<{ answer: MovePlanResponse | null; suggest: boolean } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const line = useRef<HTMLDivElement>(null);
  const [refocus, setRefocus] = useState(0);
  const anchor = useRef<HTMLSpanElement>(null);
  // where the focus goes once what held it went
  const next = useRef<HTMLElement | null>(null);
  const dialog = useRef<HTMLDivElement | null>(null);
  // the confirm's start went out: from then on nothing closes it, and nothing sends it again
  const sending = useRef(false);
  // this page gave the answer, read where a render has not happened yet: one another device gave closes the confirm instead
  const answeredHere = useRef(answered);
  // the PC's own app in a browser (a phone's included), nothing on the hosted shell's page of a PC
  const asking = enabled && !answered && shellMode() === null;

  useEffect(() => {
    if (!asking) return;
    const asked = new AbortController();
    // a page that may not move this PC is refused (403), as is an older server: then there is nothing to suggest
    void Promise.all([fetchMovePlan(asked.signal), fetchMoveSuggestion(asked.signal)]).then(
      ([answer, facts]) => { if (!asked.signal.aborted) setRead({ answer, suggest: suggested(answer, facts) }); },
      () => { if (!asked.signal.aborted) setRead({ answer: null, suggest: false }); },
    );
    return () => asked.abort();
  }, [asking]);
  const lineShown = asking && !confirming && read?.suggest === true;
  const watching = usePageVisible() && lineShown;
  useEffect(() => {
    if (!watching) return;
    const asked = new AbortController();
    let reading = false;
    const timer = setInterval(() => {
      if (reading) return;
      reading = true;
      void Promise.all([fetchMovePlan(asked.signal), fetchMoveSuggestion(asked.signal)]).finally(() => { reading = false; }).then(([answer, facts]) => {
        if (asked.signal.aborted) return;
        const suggest = suggested(answer, facts);
        if (!suggest && line.current?.contains(document.activeElement) === true) focusNext();
        setRead({ answer, suggest });
      }, () => {});
    }, SHOWN_READ_MS);
    return () => { asked.abort(); clearInterval(timer); };
  }, [watching]);
  // a relay id that arrives after the first render may find this tab's copy of an answer a reload left pending
  useEffect(() => {
    if (!answerPending(pc)) return;
    setPending(true);
    setAnswered(true);
  }, [pc]);
  // the answer goes to the PC until it is taken: each sending is given up after ATTEMPT_MS, and a refusal or a give-up
  // is sent again after RESEND_MS; nothing more is sent once the page lets the line go
  useEffect(() => {
    if (!pending) return;
    let live = true;
    let again: number | undefined;
    const sending = new AbortController();
    const limit = window.setTimeout(() => sending.abort(), ATTEMPT_MS);
    answerMoveSuggestion(sending.signal).then(
      () => { holdAnswer(pcNow.current, false); if (live) setPending(false); },
      () => { if (live) again = window.setTimeout(() => setResend((count) => count + 1), RESEND_MS); },
    ).finally(() => window.clearTimeout(limit));
    return () => { live = false; sending.abort(); window.clearTimeout(limit); window.clearTimeout(again); };
  }, [pending, resend]);
  useEffect(() => {
    if (!confirming) return;
    const asked = new AbortController();
    // one read at a time: a slow one is waited for, not stacked on
    let reading = false;
    const timer = setInterval(() => {
      if (reading) return;
      reading = true;
      void fetchMoveSuggestion(asked.signal).finally(() => { reading = false; }).then((facts) => {
        if (asked.signal.aborted || !facts.answered || answeredHere.current || sending.current) return;
        const held = dialog.current?.contains(document.activeElement) === true;
        // answered on the PC already: the line goes too, and nothing is sent from here
        if (held) focusNext();
        setAnswered(true);
        setConfirming(false);
      }, () => {});
    }, POLL_MS);
    return () => { asked.abort(); clearInterval(timer); };
  }, [confirming]);
  // the control that opened what just went is gone with it: the focus goes to the next one, not to the page. That one is
  // found while the anchor (after the line) is still there, since a suggestion that went leaves nothing in the column
  useLayoutEffect(() => {
    if (refocus === 0) return;
    next.current?.focus({ preventScroll: true });
    next.current = null;
  }, [refocus]);
  function focusNext(): void {
    next.current = anchor.current === null ? null : controlAfter(anchor.current);
    setRefocus((count) => count + 1);
  }

  const answer = (): void => {
    answeredHere.current = true;
    holdAnswer(pc, true);
    setPending(true);
    setAnswered(true);
  };
  const leave = (): void => {
    focusNext();
    answer();
  };
  const phase: Phase = confirming ? "confirming" : !asking ? "off" : read === null ? "asking" : read.suggest ? "shown" : "none";
  useShownCount("move_suggestion", phase === "shown", LOCAL_MACHINE);
  // nothing of an idle or answered suggestion sits in the pane column, whose first child decides the phone's glass header
  // (App.tsx) and the fold cover's layout: its phase, for the tests, is marked on the body instead
  return (
    <>
      {createPortal(<span hidden data-move-suggestion={phase} />, document.body)}
      {phase === "shown" && (
        <div ref={line} className="update-notice" role="status" data-testid="move-suggestion">
          <span>{t("Use herdr-core for independent scrolling on each device. Review what would move from herdr.")}</span>
          <div className="lan-exposure-actions">
            <button type="button" className="btn" onClick={() => setConfirming(true)}>{t("Move…|move suggestion")}</button>
            <button type="button" className="btn btn-ghost" onClick={leave}>{t("Not now")}</button>
            <button type="button" className="icon-button update-notice-dismiss" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={leave}><X /></button>
          </div>
        </div>
      )}
      {(phase === "shown" || phase === "confirming") && <span ref={anchor} hidden />}
      {confirming && read?.answer && <MoveConfirm answer={read.answer} sending={sending} holder={dialog} onAnswer={answer}
        onClose={() => { if (sending.current) return; leave(); setConfirming(false); }}
        onStarted={() => { setConfirming(false); onStarted(); }} />}
    </>
  );
}
