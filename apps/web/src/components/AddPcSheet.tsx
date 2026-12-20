// allow: SIZE_OK — cohesive 4-step modal sheet state machine (new/join modes and phases)
import "./RelayShell.css";
import "./AddPcSheet.css";

import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Check, X } from "lucide-react";

import type { MyPc } from "../lib/account/myPcs.ts";
import { useLocale, useT } from "../lib/i18n.ts";
import type { RelayFailure, RelayShellState } from "../lib/relay/shellState.ts";
import { SHEET_QUERY } from "../lib/sheets.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { approveOnLine } from "./approveOnLine.ts";
import { relayFailureText } from "./relayFailureText.ts";
import { EnrollmentStatus } from "./EnrollmentStatus.tsx";
import { JoinWait } from "./JoinWait.tsx";
import { KeyFingerprintWait } from "./PendingKeys.tsx";
import { UiDialog, UiDialogBody, UiDialogFooter, UiDialogTitle } from "./ui/Dialog.tsx";

export type AddPcSheetMode = "new" | "join";
export type AddPcPhase = "start" | "confirm" | "connecting" | "compare" | "wrong" | "approving" | "ready" | "failed";
export type AddPcStepStatus = "done" | "current" | "running" | "todo" | "failed";

export function addPcPhase(pc: MyPc, state: RelayShellState): AddPcPhase {
  switch (state.kind) {
    case "confirm": return state.offer.server_id === pc.server_id ? "confirm" : "start";
    case "connecting": return "connecting";
    case "compare": return state.wrong ? "wrong" : state.confirmed ? "approving" : "compare";
    case "ready": return state.server_id === pc.server_id ? "ready" : "start";
    case "failed": return "failed";
    case "app-outdated": case "code-compare": case "code-entry": case "code-looking": case "empty": case "forged":
    case "forgotten": case "list": case "offer-changed": case "outdated":
    default: return "start";
  }
}

function activeStepIndex(mode: "new" | "join", phase: AddPcPhase, failure: RelayFailure | null): number {
  if (phase === "ready") return 3;
  // the relay turns a new device away only once both people confirmed the digits: the steps before it went right
  if (phase === "approving" || (phase === "failed" && (failure === "pair-declined" || failure === "pair-unanswered" || failure === "new-devices-refused"))) return 2;
  if (mode === "new" || phase === "compare" || phase === "wrong") return 1;
  return 0;
}

export function addPcSteps(mode: "new" | "join", phase: AddPcPhase, failure: RelayFailure | null): AddPcStepStatus[] {
  if (phase === "ready") return ["done", "done", "done", "done"];
  const at = activeStepIndex(mode, phase, failure);
  return [0, 1, 2, 3].map((step) => step < at ? "done" : step > at ? "todo" : phase === "failed" ? "failed" : mode === "join" && phase === "start" ? "current" : "running");
}

export interface AddPcSheetProps {
  mode: AddPcSheetMode; pc: MyPc; state: RelayShellState;
  onJoin: (pc: MyPc, options?: { typed?: boolean }) => void; onPair: () => void; onMatch: (typed?: string) => void;
  onRetry?: () => void; onOpenPc?: () => void; onCancel: () => void; onClose: () => void;
}

const APPROVE_COMMAND = "ovis pair --approve";

const SHEET_CLASS = "add-pc-sheet [@media(min-width:641px)]:w-[min(100%,var(--relay-sheet-w))] focus:outline-none";
const HEAD_CLASS = "modal-header add-pc-head block border-b-0 px-5 pt-4 pb-0";
const BODY_CLASS = "add-pc-body flex flex-col gap-4";
const FOOTER_CLASS = "add-pc-footer [@media(max-width:640px)]:flex-col [@media(max-width:640px)]:items-stretch [@media(max-width:640px)]:px-4 [@media(max-width:640px)]:py-3 [@media(max-width:640px)]:[&_.btn]:min-h-[var(--touch-target)] [@media(max-width:640px)]:[&_.btn]:w-full";
const COPY_CLASS = "relay-shell-copy m-0 text-md leading-[var(--lh-base)] text-text-dim text-pretty";
const DETAIL_CLASS = "relay-shell-detail mt-3 mb-0 text-xs text-text-dim wrap-anywhere";
const DIGITS_CLASS = "relay-shell-digits my-2 text-center font-mono text-pairing font-semibold tracking-[var(--tracking-code)] tabular-nums text-text-strong";
const PROBLEM_CLASS = "add-pc-problem m-0 mb-1 text-md font-medium text-status-blocked break-words text-pretty";
const WAIT_CLASS = "relay-shell-wait m-0 grid place-items-center [&_.relay-shell-detail]:mt-2 [&_.relay-shell-detail]:text-center";

function barClass(status: AddPcStepStatus): string {
  if (status === "done") return "h-[var(--relay-step-bar)] rounded-pill bg-status-done";
  if (status === "running" || status === "current") return "h-[var(--relay-step-bar)] rounded-pill bg-primary";
  if (status === "failed") return "h-[var(--relay-step-bar)] rounded-pill bg-status-blocked";
  return "h-[var(--relay-step-bar)] rounded-pill bg-switch-track shadow-inset";
}

function markClass(status: AddPcStepStatus): string {
  const base = "add-pc-mark mt-[calc((var(--fs-md)*var(--lh-base)-var(--icon-size))/2)] grid size-[var(--icon-size)] place-items-center rounded-pill [&>svg]:size-3";
  switch (status) {
    case "done": return `${base} bg-status-done-tint text-status-done shadow-none`;
    case "current": return `${base} text-text-strong shadow-[inset_0_0_0_calc(2*var(--hairline))_var(--text-dim)]`;
    case "running": return `${base} shadow-[inset_0_0_0_calc(2*var(--hairline))_var(--status-working)] after:size-[var(--dot-size)] after:rounded-pill after:bg-status-working after:content-[''] after:[animation:pulse_var(--dur-pulse)_var(--ease-pulse)_infinite] motion-reduce:after:animate-none`;
    case "failed": return `${base} bg-status-blocked-tint text-status-blocked shadow-none`;
    case "todo": return `${base} text-text-dim shadow-[inset_0_0_0_var(--hairline)_var(--border-strong)]`;
  }
}

/** A sentence with a command in it, the command kept on one line as code. */
function withCommand(sentence: string, command: string): ReactNode {
  const at = sentence.indexOf(command);
  if (at < 0) return sentence;
  return <>{sentence.slice(0, at)}<code className="add-pc-command font-mono whitespace-nowrap">{command}</code>{sentence.slice(at + command.length)}</>;
}

export function AddPcSheet({ mode, pc, state, onJoin, onPair, onMatch, onRetry, onOpenPc, onCancel, onClose }: AddPcSheetProps) {
  const t = useT(), locale = useLocale(), phone = useMediaQuery(SHEET_QUERY);
  const id = useId();
  const name = pc.name;
  const phase = addPcPhase(pc, state);
  const surface = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const digitsInputRef = useRef<HTMLInputElement>(null);
  const challenge = state.kind === "compare" ? state.challenge ?? 0 : 0;
  const [submittedFor, setSubmittedFor] = useState<number | null>(null);
  const [retriedChallenge, setRetriedChallenge] = useState<number | null>(null);
  const prevChallenge = useRef<number | null>(null);

  if (state.kind === "compare" && state.wrong && challenge > 0 && retriedChallenge !== challenge) setRetriedChallenge(challenge);

  // Capture the external opener before the portal moves focus and restore after sibling layout effects clear `inert`.
  useLayoutEffect(() => {
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }, []);
  useEffect(() => () => {
    const target = opener.current;
    if (target?.isConnected && (document.activeElement === null || document.activeElement === document.body)) {
      target.focus({ preventScroll: true });
    }
  }, []);

  useLayoutEffect(() => {
    if (phase === "compare" && state.kind === "compare" && state.typed) {
      if (prevChallenge.current !== null && prevChallenge.current !== challenge && digitsInputRef.current) digitsInputRef.current.value = "";
      prevChallenge.current = challenge;
    }
  }, [phase, challenge, state.kind]);

  useLayoutEffect(() => { const node = surface.current; if (node !== null && !node.contains(document.activeElement)) node.focus({ preventScroll: true }); }, [phase, mode]);

  const close = (): void => { if (phase !== "start" && phase !== "failed" && phase !== "ready") onCancel(); onClose(); };

  const pendingTyped = phase === "compare" && state.kind === "compare" && state.typed === true && submittedFor === challenge;

  const submitDigits = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (pendingTyped) return;
    const field = event.currentTarget.elements.namedItem("digits") as HTMLInputElement | null;
    setSubmittedFor(challenge);
    onMatch((field?.value ?? "").replace(/\s/g, ""));
  };

  const cancel = <button key="cancel" type="button" className="btn" onClick={close}>{t("Cancel")}</button>, done = <button key="close" type="button" className="btn" onClick={close}>{t("Close")}</button>;
  const pairActions = (secondary: ReactNode, primary: ReactNode): ReactNode => phone ? <>{primary}{secondary}</> : <>{secondary}{primary}</>;
  let title: string, sub: string, body: ReactNode = null, actions: ReactNode;
  title = mode === "new" ? t("Add {name} to your account", { name }) : t("Add this device to {name}", { name });
  sub = mode === "new"
    ? t("Type the number {name} shows on its own screen, then approve there.", { name })
    : t("Compare with the number on {name}, then approve on that PC.", { name });
  switch (phase) {
    case "start":
      actions = mode === "new"
        ? pairActions(cancel, <button key="primary" type="button" className="btn btn-primary" data-sheet-primary onClick={() => onJoin(pc, { typed: true })}>{t("Add this PC")}</button>)
        : pairActions(cancel, <button key="primary" type="button" className="btn btn-primary" data-sheet-primary onClick={() => onJoin(pc)}>{t("Ask to join")}</button>);
      break;
    case "confirm":
      body = <p className={COPY_CLASS}>{t("Pair with {name}?", { name })}</p>;
      actions = pairActions(cancel, <button key="primary" type="button" className="btn btn-primary" data-sheet-primary onClick={onPair}>{t("Pair")}</button>);
      break;
    case "connecting":
      body = state.kind === "connecting" && (state.waiting === true || state.hold !== undefined) ? <JoinWait pc={name} retryAt={state.unseenRetryAt} />
        : state.kind === "connecting" && state.keyFingerprint !== undefined ? <KeyFingerprintWait pc={name} fingerprint={state.keyFingerprint} />
        : <div className={WAIT_CLASS} role="status"><div className="boot-spinner" aria-hidden="true" /><p className={DETAIL_CLASS}>{t("Connecting to {name}…", { name })}</p></div>;
      actions = cancel;
      break;
    case "compare": {
      const typed = state.kind === "compare" && state.typed === true;
      const digits = state.kind === "compare" ? state.digits : "";
      const freshAfterWrong = retriedChallenge !== null && challenge > retriedChallenge;
      if (typed) {
        body = (
          <form id={`${id}-digits-form`} className="relay-shell-code-form add-pc-typed mt-0 flex flex-col gap-2 [&>.relay-shell-detail]:mt-0 [&_.field]:mb-0" onSubmit={submitDigits}>
            <div className="field">
              <label className="field-label" htmlFor={`${id}-digits`}>{t("Number on {name}", { name })}</label>
              <input ref={digitsInputRef} id={`${id}-digits`} name="digits" className="input relay-shell-code-input h-[var(--touch-target)] min-h-[var(--touch-target)] w-full rounded-md border border-border bg-input px-3 text-center font-mono text-[length:var(--fs-input)] tracking-[var(--tracking-code)] text-text-strong uppercase focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]" aria-label={t("Number on {name}", { name })} inputMode="numeric" pattern="[0-9 ]{6,7}" maxLength={7} autoComplete="one-time-code" disabled={pendingTyped} required autoFocus />
            </div>
            <p className={DETAIL_CLASS}>{freshAfterWrong ? t("A new number is shown on {name} because the previous number changed.", { name }) : t("{name} shows six digits on its own screen now. Type them here, then approve on {name}.", { name })}</p>
          </form>
        );
        actions = pairActions(cancel, <button key="primary" type="submit" form={`${id}-digits-form`} className="btn btn-primary" data-sheet-primary disabled={pendingTyped} aria-busy={pendingTyped ? true : undefined}>{t("Add this PC")}</button>);
      } else {
        body = (
          <>
            <p className={DIGITS_CLASS} aria-label={digits.split("").join(" ")}>{`${digits.slice(0, 3)} ${digits.slice(3)}`}</p>
            <p className={COPY_CLASS}>{t("Check that this number matches where you approve, then approve.")}</p>
          </>
        );
        actions = pairActions(cancel, <button key="primary" type="button" className="btn btn-primary" data-sheet-primary onClick={() => onMatch()}>{t("The numbers match")}</button>);
      }
      break;
    }
    case "wrong":
      body = (
        <div role="alert">
          <p className={PROBLEM_CLASS}>{t("That is not the number {name} shows", { name })}</p>
          <p className={COPY_CLASS}>{t("Nothing was added. Try again to compare a new number, and type the one {name} shows.", { name })}</p>
        </div>
      );
      actions = onRetry ? pairActions(cancel, <button key="primary" type="button" className="btn btn-primary" data-sheet-primary data-action="retry" onClick={onRetry}>{t("Try again")}</button>) : done;
      break;
    case "approving":
      // a first join: the PC compares this number beside its Approve, so it stays on screen with the one line
      if (state.kind === "compare" && state.approveOn !== undefined) {
        body = (
          <div role="status">
            <p className={DIGITS_CLASS} aria-label={state.digits.split("").join(" ")}>{`${state.digits.slice(0, 3)} ${state.digits.slice(3)}`}</p>
            <p className={COPY_CLASS}>{approveOnLine(t, state.approveOn)}</p>
          </div>
        );
        actions = cancel;
        break;
      }
      body = (
        <div className={WAIT_CLASS} role="status">
          <div className="boot-spinner" aria-hidden="true" />
          <p className={DETAIL_CLASS}>{t("Approve this device on {name} within 90 seconds to finish.", { name })}</p>
        </div>
      );
      actions = cancel;
      break;
    case "ready":
      body = <><p className={COPY_CLASS} role="status">{t("{name} is ready to open on this device.", { name })}</p><EnrollmentStatus state={state.kind === "ready" ? state.enrollment : undefined} {...(onRetry ? { retry: onRetry } : {})} /></>;
      actions = pairActions(cancel, <button key="primary" type="button" className="btn btn-primary" data-sheet-primary onClick={() => (onOpenPc ?? onClose)()}>{t("Open PC")}</button>);
      break;
    case "failed": {
      const failure = state.kind === "failed" ? relayFailureText(t, state.failure, name, state.detail, state.keyApproval ?? mode) : null;
      body = failure && (
        <div role="alert">
          <p className={PROBLEM_CLASS}>{failure.title}</p>
          {failure.copy && <p className={COPY_CLASS}>{failure.copy}</p>}
          {failure.detail !== null && <p className={DETAIL_CLASS}><code>{failure.detail}</code></p>}
        </div>
      );
      actions = failure?.retry && onRetry
        ? pairActions(done, <button key="primary" type="button" className="btn btn-primary" data-sheet-primary data-action="retry" onClick={onRetry}>{t("Try again")}</button>)
        : done;
      break;
    }
  }

  // a join a PC's own page offers: one press to ask, then the number alone, which the PC checks and approves
  if ((state.kind === "confirm" || state.kind === "compare") && state.alone === true) {
    const asking = state.kind === "confirm";
    const pressing = state.kind === "compare" && !state.confirmed;
    return (
      <UiDialog
        open
        onClose={close}
        surfaceRef={surface}
        finalFocus={false}
        lang={locale}
        aria-labelledby={`${id}-title`}
        tabIndex={-1}
        data-add-pc-mode={mode}
        data-add-pc-phase={asking ? "confirm" : "compare"}
        className={`${SHEET_CLASS} add-pc-alone`}
      >
        <header className={HEAD_CLASS}><UiDialogTitle id={`${id}-title`}>{asking ? t("Add this device to {name}", { name }) : t("Approve it on {name}", { name })}</UiDialogTitle></header>
        {state.kind === "compare" && (
          <UiDialogBody className={BODY_CLASS}>
            <p className={DIGITS_CLASS} aria-label={state.digits.split("").join(" ")}>{`${state.digits.slice(0, 3)} ${state.digits.slice(3)}`}</p>
            <p className={COPY_CLASS}>{pressing ? t("Check that this number matches where you approve, then approve.") : state.approveOn === undefined ? t("Approve it if the PC shows the same number.") : approveOnLine(t, state.approveOn)}</p>
          </UiDialogBody>
        )}
        <UiDialogFooter className={FOOTER_CLASS}>{asking ? pairActions(cancel, <button key="primary" type="button" className="btn btn-primary" data-sheet-primary onClick={onPair}>{t("Ask to join")}</button>)
          : pressing ? pairActions(cancel, <button key="primary" type="button" className="btn btn-primary" data-sheet-primary onClick={() => onMatch()}>{t("The numbers match")}</button>) : cancel}</UiDialogFooter>
        {/* a first join is the PC's alone to approve: no other way to point at */}
        {state.kind === "compare" && state.approveOn === undefined && (
          <details className="add-pc-other px-4 pt-0 pb-4 text-center text-sm text-text-dim [&_summary]:inline-flex [&_summary]:min-h-[var(--pointer-target)] [&_summary]:cursor-pointer [&_summary]:items-center [&_summary]:text-text">
            <summary>{t("Another way")}</summary>
            <p className={DETAIL_CLASS}>{withCommand(t("In the PC's terminal: ovis pair --approve"), APPROVE_COMMAND)}</p>
          </details>
        )}
      </UiDialog>
    );
  }

  const failureKind = state.kind === "failed" ? state.failure : null;
  // a first join waits on the PC alone: the number and its one line, no steps or subtitle about who else approves
  const waitsOnPc = phase === "approving" && state.kind === "compare" && state.approveOn !== undefined;
  const alone = waitsOnPc || state.accountSignIn === true;
  const stepNumber = activeStepIndex(mode, phase, failureKind) + 1;
  const statuses = addPcSteps(mode, phase, failureKind);
  const steps = alone ? null : (mode === "new" ? [
    [t("{name} signed in", { name }), t("It asked to join your account")],
    [t("Type the number {name} shows", { name }), t("Proves you are looking at that PC")],
    [t("Approve on {name}", { name }), t("The PC decides who gets in, not the account")],
    [t("Ready"), t("This device can open {name}", { name })],
  ] : [
    [t("Pair"), t("The PC decides who gets in, not the account")],
    [t("Compare with the number on {name}", { name }), t("Proves you are looking at that PC")],
    [t("Approve on {name}", { name }), t("The PC decides who gets in, not the account")],
    [t("Ready"), t("This device can open {name}", { name })],
  ]).map(([label, detail], step) => ({ label, detail, status: statuses[step] ?? "todo" }));

  return (
    <UiDialog
      open
      onClose={close}
      surfaceRef={surface}
      finalFocus={false}
      lang={locale}
      aria-labelledby={`${id}-title`}
      {...(alone ? {} : { "aria-describedby": `${id}-sub` })}
      tabIndex={-1}
      data-add-pc-mode={mode}
      data-add-pc-phase={phase}
      className={SHEET_CLASS}
    >
      <header className={HEAD_CLASS}>
        {/* the thin bars alone say where it stands; the step's number is the bars' own, for a screen reader */}
        {steps && <div className="add-pc-bars mb-3 grid grid-cols-4 gap-2" role="progressbar" aria-label={title} aria-valuemin={1} aria-valuemax={4} aria-valuenow={stepNumber} aria-valuetext={t("Step {n} of {total}", { n: stepNumber, total: 4 })}>{steps.map(({ status }, step) => <span key={step} className={barClass(status)} data-bar={status} />)}</div>}
        <UiDialogTitle id={`${id}-title`}>{title}</UiDialogTitle>
        {!alone && <p className="add-pc-sub mt-1 mb-0 max-w-[65ch] text-md leading-[var(--lh-base)] break-words text-text-dim text-pretty" id={`${id}-sub`}>{sub}</p>}
      </header>
      <UiDialogBody className={BODY_CLASS}>
        {body}
        {steps && (
          <ol className="add-pc-steps m-0 list-none p-0">
            {steps.map(({ label, detail, status }, step) => (
              <li key={step} className="grid grid-cols-[var(--icon-size)_minmax(0,1fr)] items-start gap-3 border-t border-border py-3 text-md leading-[var(--lh-base)] first:border-t-0 last:pb-0" data-step={status} {...(status === "running" || status === "current" ? { "aria-current": "step" } : {})}>
                <span className={markClass(status)} aria-hidden="true">{status === "done" ? <Check /> : status === "failed" ? <X /> : null}</span>
                <span className="add-pc-step-text">
                  <span className={`add-pc-step-label block break-words text-pretty ${status === "done" ? "font-medium text-text-dim" : status === "todo" ? "font-normal text-text-dim" : "font-medium text-text-strong"}`}>{label}</span>
                  <span className="add-pc-step-detail mt-1 block text-xs break-words text-text-dim text-pretty">{detail}</span>
                </span>
                {status === "done" && <span className="visually-hidden">{t("Done")}</span>}
                {status === "failed" && <span className="visually-hidden">{t("Failed")}</span>}
              </li>
            ))}
          </ol>
        )}
      </UiDialogBody>
      {actions !== null && <UiDialogFooter className={FOOTER_CLASS}>{actions}</UiDialogFooter>}
    </UiDialog>
  );
}
