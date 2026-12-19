import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ChevronRight, Monitor } from "lucide-react";

import { STORE_PAGES } from "../lib/appShell.ts";
import { copyText } from "../lib/clipboard.ts";
import { useT } from "../lib/i18n.ts";
import { ExternalLink } from "../lib/externalLink.ts";
import { useResolvedLanguage } from "../lib/settingsSelectors.ts";
import type { KeyMismatch, RelayShellState } from "../lib/relay/shellState.ts";
import { serverScopePath } from "../lib/shellMode.ts";
import { describeUpdate } from "../lib/updateProgress.ts";
import { useAnnouncedText } from "../lib/useAnnouncedText.ts";
import { followUnlessOffline } from "../lib/useOffline.ts";
import { pcRow } from "../lib/relay/pcRow.ts";
import { AccountSignIn, CheckPcsButton, PcStatusLine } from "./AccountPcs.tsx";
import { JoinWait } from "./JoinWait.tsx";
import { KeyId } from "./KeyId.tsx";
import { KeyFingerprintWait } from "./PendingKeys.tsx";
import { approveOnLine } from "./approveOnLine.ts";
import { relayFailureText, reachFailure, type RelayFailureFlow } from "./relayFailureText.ts";
import type { RelayShellProps } from "./RelayShell.tsx";
import { canScanQr } from "./RelayAddPc.tsx";
import { SheepMascot } from "./SheepMascot.tsx";
import { endPairCodeComposition, typePairCode } from "../lib/pairCodeInput.ts";
import { SHEET_QUERY } from "../lib/sheets.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { useFocusTrap } from "../lib/useFocusTrap.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { codeFailureText, type TypedCodeFailure } from "./codeFailureText.ts";
import { EnrollmentStatus } from "./EnrollmentStatus.tsx";
import { UiDialog, UiDialogBody, UiDialogFooter, UiDialogTitle } from "./ui/Dialog.tsx";

const TITLE_CLASS = "relay-shell-title m-0 mb-2 text-lg leading-[var(--lh-tight)] font-semibold tracking-[var(--tracking-tight)] wrap-anywhere text-text-strong";
const COPY_CLASS = "relay-shell-copy m-0 text-md leading-[var(--lh-base)] text-text-dim text-pretty";
const DETAIL_CLASS = "relay-shell-detail mt-3 mb-0 text-xs wrap-anywhere text-text-dim";
const DIGITS_CLASS = "relay-shell-digits my-4 text-center font-mono text-pairing font-semibold tracking-[var(--tracking-code)] tabular-nums text-text-strong";
const WAIT_CLASS = "relay-shell-wait mt-4 mb-0 grid place-items-center";
const ACTIONS_CLASS = "relay-shell-actions mt-5 flex flex-col gap-2 [&_.btn]:h-auto [&_.btn]:min-h-[var(--touch-target)] [&_.btn]:w-full [&_.btn]:min-w-0 [&_.btn]:py-2 [&_.btn]:text-center [&_.btn]:leading-[var(--lh-tight)] [&_.btn]:whitespace-normal [&_.btn]:wrap-anywhere";
const CODE_INPUT_CLASS = "input relay-shell-code-input h-[var(--touch-target)] min-h-[var(--touch-target)] w-full rounded-md border border-border bg-input px-3 text-center font-mono text-[length:var(--fs-input)] tracking-[var(--tracking-code)] text-text-strong uppercase focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]";
const SHEET_CLASS = "add-pc-sheet [@media(min-width:641px)]:w-[min(100%,var(--relay-sheet-w))] focus:outline-none";
const FOOTER_CLASS = "add-pc-footer [@media(max-width:640px)]:flex-col [@media(max-width:640px)]:items-stretch [@media(max-width:640px)]:px-4 [@media(max-width:640px)]:py-3 [@media(max-width:640px)]:[&_.btn]:min-h-[var(--touch-target)] [@media(max-width:640px)]:[&_.btn]:w-full";

/** Why the plain screen is up (#16): what the person does next on the PC, or why nothing goes on. */
export type PlainReason = "allow" | "type" | "off" | "declined" | "refused" | "unanswered" | "removed";

/**
 * #16: the one plain screen a signed-in device waits on while the join a launch asked by itself goes on, or after this
 * device was removed from a PC, app and browser alike: the PC's name, one line with what to do there (press Approve, type
 * this number, turn Ovis on, ask again after a decline, a refusal or a removal), the number when the join shows one, and under it
 * the PC screen's QR way in (a code in a browser). No tabs, no banner, no list.
 */
export function PcApprovalWait({ reason, name, digits = null, flow, onQr, onCheck, onAskAgain }: {
  readonly reason: PlainReason; readonly name: string | null; readonly digits?: string | null;
  /** for a removal: how this device came to the PC, which says its way back (relayFailureText) */
  readonly flow?: RelayFailureFlow | undefined;
  readonly onQr: () => void; readonly onCheck?: (() => void) | undefined; readonly onAskAgain?: (() => void) | undefined;
}) {
  const t = useT();
  const removed = reason === "removed" ? relayFailureText(t, "revoked", name ?? t("this PC"), null, flow) : null;
  const line = (() => {
    switch (reason) {
      case "allow": return t("Press [Approve] on {name}", { name: name ?? t("this PC") });
      case "type": return t("Type this number on {name}", { name: name ?? t("this PC") });
      case "off": return name === null ? t("Turn on Ovis on the PC") : t("{name} is not answering. Check that Ovis is running on it.", { name });
      case "declined": return t("Not approved. Ask again, then press [Approve] on {name}.", { name: name ?? t("this PC") });
      // the PC turned the request down before anybody was asked (in no account yet, paused after too many tries): nobody declined it
      case "refused": return t("{name} cannot take this device yet", { name: name ?? t("this PC") });
      case "unanswered": return t("No answer from {name}", { name: name ?? t("this PC") });
      case "removed": return removed!.title;
      default: {
        const exhaustive: never = reason;
        return exhaustive;
      }
    }
  })();
  const waiting = reason === "allow" || reason === "type";
  const problem = reason === "declined" || reason === "refused" || reason === "unanswered" || reason === "removed";
  return (
    <div className="relay-shell account-centered relay-approval-wait flex w-[min(100%,var(--relay-signin-w))] min-w-0 flex-col items-stretch rounded-none border-0 bg-transparent p-0 text-center [&_.relay-shell-mark]:mx-auto" data-approval-wait={name === null && reason === "off" ? "no-pc" : reason === "allow" || reason === "type" ? "pc" : reason}>
      {name !== null && <h1 className={TITLE_CLASS}>{name}</h1>}
      <p className={problem ? `${COPY_CLASS} add-pc-problem mb-1 font-medium break-words text-status-blocked` : COPY_CLASS} role={problem ? "alert" : "status"}>{line}</p>
      {removed !== null && <p className={COPY_CLASS}>{removed.copy}</p>}
      {digits !== null && digits !== "" && <p className={DIGITS_CLASS} aria-label={digits.split("").join(" ")}>{`${digits.slice(0, 3)} ${digits.slice(3)}`}</p>}
      {waiting && <div className={WAIT_CLASS}><div className="boot-spinner" aria-hidden="true" /></div>}
      {onAskAgain && <button type="button" className="btn btn-primary" data-action="ask-again" onClick={onAskAgain}>{t("Ask again")}</button>}
      {onCheck && <button type="button" className="btn" data-action="check-again" onClick={onCheck}>{t("Check again")}</button>}
      <button type="button" className="btn btn-ghost account-link mt-0 inline-flex h-auto min-h-[var(--touch-target)] w-full min-w-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent px-3 py-2 text-center font-[inherit] text-sm leading-[var(--lh-tight)] font-medium whitespace-normal wrap-anywhere tabular-nums text-text no-underline hover:enabled:bg-hover hover:enabled:text-text-strong disabled:cursor-default disabled:opacity-55 forced-colors:border" data-action="approval-wait-qr" onClick={onQr}>{canScanQr() ? t("Or scan the QR on the PC's screen") : t("Or pair with a code")}</button>
    </div>
  );
}

function PcCard({ name, detail = null }: { readonly name: string; readonly detail?: string | null }) {
  return (
    <div className="relay-step-cards mt-6 flex flex-col gap-3">
      <div className="relay-step-card flex min-w-0 items-center gap-4 rounded-lg border border-border bg-panel p-4">
        <span className="relay-step-card-icon grid size-[var(--relay-step-icon)] flex-none place-items-center rounded-md bg-elevated text-text-strong [&>svg]:size-[var(--icon-size)]"><Monitor aria-hidden="true" /></span>
        <span className="relay-step-card-text flex min-w-0 flex-col gap-1"><span className="relay-step-card-name min-w-0 text-lg font-semibold wrap-anywhere text-text-strong">{name}</span>{detail !== null && <span className="relay-step-card-detail text-sm text-text-dim">{detail}</span>}</span>
      </div>
    </div>
  );
}

export interface TypedDigitsProps {
  readonly pc: string;
  readonly onSubmit: (digits: string) => void;
  readonly cancel?: ReactNode;
  readonly challenge?: number | undefined;
  readonly compact?: boolean | undefined;
  readonly formId?: string | undefined;
}

/**
 * Adding a PC listed in the account: the six digits come from that PC's own screen, typed here, so a
 * PC someone else listed under a familiar name cannot be added with a tap. Kept in the input itself.
 */
export function TypedDigits({ pc, onSubmit, cancel, challenge, compact = false, formId }: TypedDigitsProps) {
  const t = useT();
  const id = useId();
  const fieldRef = useRef<HTMLInputElement>(null);
  const lastChallenge = useRef(challenge);
  useEffect(() => {
    if (challenge !== undefined && lastChallenge.current !== undefined && challenge !== lastChallenge.current && fieldRef.current) fieldRef.current.value = "";
    lastChallenge.current = challenge;
  }, [challenge]);
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    onSubmit((event.currentTarget.elements.namedItem("digits") as HTMLInputElement).value.replace(/\s/g, ""));
  };
  const label = t("Number on {name}", { name: pc });
  return (
    <>
      {!compact && <h1 className={TITLE_CLASS}>{t("Type the number {name} shows", { name: pc })}</h1>}
      {!compact && <p className={COPY_CLASS}>{t("{name} shows six digits on its own screen now. Type them here, then approve on {name}.", { name: pc })}</p>}
      <p className={DETAIL_CLASS}>{t("No number on {name}? Cancel, then tap {name} in your list.", { name: pc })}</p>
      <form id={formId} className="relay-shell-code-form mt-3 flex flex-col gap-2" onSubmit={submit}>
        <label className="relay-shell-field-label block text-start text-sm font-medium text-text-strong" htmlFor={`${id}-digits`}>{label}</label>
        <input ref={fieldRef} id={`${id}-digits`} name="digits" className={CODE_INPUT_CLASS} aria-label={label} placeholder="000 000" inputMode="numeric" pattern="[0-9 ]{6,7}" maxLength={7} autoComplete="one-time-code" required autoFocus />
        {cancel !== undefined && <div className={ACTIONS_CLASS}><button type="submit" className="btn btn-primary">{t("Add this PC")}</button>{cancel}</div>}
      </form>
    </>
  );
}

/**
 * The id named and the id of the key that is not it, groups that differ marked, each labelled by
 * where it came from.
 */
export function KeyIds({ mismatch, named }: { readonly mismatch: KeyMismatch; readonly named: "link" | "paired" }) {
  const t = useT();
  const expected = named === "link" ? t("ID this link names") : t("ID this phone paired with");
  const received = mismatch.from === "link" ? t("ID of the key this link carries") : t("ID of the key this phone saved");
  return (
    <>
      <dl className="relay-shell-keys mt-4 mb-0 rounded-sm border border-border bg-input p-3 [&_dd]:mt-1 [&_dd]:mb-3 [&_dt]:text-sm [&_dt]:text-text-dim">
        <dt>{expected}</dt>
        <dd><KeyId id={mismatch.expected} label={expected} /></dd>
        <dt>{received}</dt>
        <dd>{mismatch.received === null ? <span className={COPY_CLASS}>{t("Not a valid key")}</span> : <KeyId id={mismatch.received} against={mismatch.expected} label={received} />}</dd>
      </dl>
      <p className={DETAIL_CLASS}>{t("Only the PC itself shows its ID, at the top of Settings → PCs & devices. Marked groups differ.")}</p>
    </>
  );
}

export const INSTALLER_COMMAND = "curl -fsSL https://ovis.sh/install.sh | sh";
export const PLUGIN_COMMANDS = "herdr plugin install ovis-sh/ovis\nherdr plugin action invoke devswha.ovis.stop\nherdr plugin action invoke devswha.ovis.start";

function CopyableCommand({ command }: { readonly command: string }) {
  const t = useT();
  const preRef = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    void copyText(command, preRef.current).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };
  return (
    <div className="relay-shell-command-row mt-2 flex items-start gap-2">
      <pre ref={preRef} className="relay-shell-command m-0 min-w-0 flex-1 rounded-sm border border-border bg-input px-3 py-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere text-text-strong select-all"><code>{command}</code></pre>
      <button type="button" className="btn relay-shell-copy-btn min-w-[calc(var(--space-8)*2+var(--space-2))] flex-none" onClick={copy}>{t(copied ? "Copied" : "Copy")}</button>
    </div>
  );
}

export interface RelayShellCardContentProps {
  readonly props: RelayShellProps;
  /** a saved PC's failure: the button that opens it by another way the phone app saved it by */
  readonly other?: ReactNode;
}

/** What continuing agrees to: Ovis's privacy policy (ovis.sh/privacy, in English and Korean), linked. */
function AgreementLine() {
  const t = useT();
  const resolvedLanguage = useResolvedLanguage();
  const privacy = resolvedLanguage === "ko" ? "https://ovis.sh/ko/privacy/" : "https://ovis.sh/privacy/";
  const [before = "", after = ""] = t("By continuing, you agree to the {privacy}.").split("{privacy}");
  return <p className="relay-shell-agreement mt-5 mb-0 text-center text-sm leading-[var(--lh-base)] text-balance text-text-dim [&_a]:text-accent">{before}<ExternalLink kind="ovis" href={privacy}>{t("Privacy Policy")}</ExternalLink>{after}</p>;
}

/**
 * While the sign-in is read nothing is claimed and the button is held; while a press is checked, the wording it was
 * made on stays up (`pressed`), so the question does not change under it.
 */
function PairConfirm({ state, pc, onPair }: { state: Extract<RelayShellProps["state"], { kind: "confirm" }>; pc: string; onPair: () => void }) {
  const t = useT();
  const checking = state.account === "checking";
  const said = checking ? state.pressed : state.account ?? "own";
  return (
    <>
      <SheepMascot screen="header" size={56} badge />
      <h1 className={TITLE_CLASS}>{said === "unlisted" ? t("Add {name} to your account?", { name: pc }) : t("Pair with {name}?", { name: pc })}</h1>
      {said === "unlisted" && <p className={COPY_CLASS}>{t("Pairing adds this PC to your Ovis account, so every device of your account can open it. Pair only with a PC you are setting up yourself.")}</p>}
      {said === "listed" && <p className={COPY_CLASS}>{t("This device joins {name} with your account's key. The PC lists it under Settings → PCs & devices, where it can be removed.", { name: pc })}</p>}
      {said === "own" && <p className={COPY_CLASS}>{t("This device gets a key of its own for {name}. The PC lists it under Settings → PCs & devices, where it can be removed.", { name: pc })}</p>}
      <PcCard name={pc} detail={said === "unlisted" ? t("Your Ovis account") : null} />
      {/* the PC's ID is there for whoever wants to compare it, not in the way; the frame's Back says Not now */}
      {said === "unlisted" && (
        <details className="relay-step-details mt-4 text-sm text-text-dim [&>summary]:min-h-[var(--touch-target)] [&>summary]:cursor-pointer [&>summary]:leading-[var(--touch-target)] [&>summary]:text-text">
          <summary>{t("Details")}</summary>
          <p className="relay-shell-code-id my-4"><KeyId id={state.offer.server_id} label={t("ID of the PC this link names")} /></p>
        </details>
      )}
      {/* a device whose confirm spoke of no account is told of none */}
      {checking && said !== "own" && <p className={DETAIL_CLASS} role="status">{t("Checking your account…")}</p>}
      <div className={ACTIONS_CLASS}>
        <button type="button" className="btn btn-primary" disabled={checking} aria-busy={checking || undefined} onClick={onPair}>{said === "unlisted" ? t("Add and pair") : t("Pair")}</button>
      </div>
    </>
  );
}

/**
 * What the card says on every screen but the front page (RelayShell draws My PCs and Add a PC itself): a pairing's steps,
 * a code typed in, a failure, an update, and the list of this device's pairings on a relay with no accounts.
 */
export function RelayShellCardContent({ props, other = null }: RelayShellCardContentProps) {
  const { state, pcStatus, onCheckPcs, scoped, iosTab, onPair, onRetry, onCancel, onBack, onForget, onUpdate, onMatch, onCodeStart, onCodeSubmit, onCodeMatch, onOpenPc, onSignIn, accountProviders } = props;
  const t = useT();
  const account = (state.kind === "list" || state.kind === "empty") && onSignIn ? state.account ?? null : null;
  const name = state.kind === "confirm" || state.kind === "code-compare" ? state.offer.name ?? null
    : state.kind === "list" || state.kind === "empty" || state.kind === "code-entry" || state.kind === "code-looking" ? null : state.name;
  const pc = name ?? t("this PC");
  const back = scoped ? <button type="button" className="btn btn-ghost" onClick={onBack}>{t("Back")}</button> : null;
  const progress = state.kind === "outdated" && state.update.phase === "installing" ? describeUpdate({ phase: "building", step: state.update.step }) : null;
  // a PC that is off or could not be reached is checked again, in the words every list of PCs uses for it
  const unreached = state.kind === "failed" && reachFailure(state.failure);
  const retry = <button type="button" className="btn btn-primary" onClick={onRetry}>{unreached ? t("Check again") : t("Try again")}</button>;
  const failure = state.kind === "failed" ? relayFailureText(t, state.failure, pc, state.detail, state.keyApproval,
    !state.pairing && state.server_id ? pcStatus?.get(state.server_id) : undefined) : null;
  // a marked pairing that stopped for a sign-in signs in right here, and goes on after it without a new scan
  const pairSignIn = state.kind === "failed" && state.failure === "sign-in-first" && onSignIn ? state.account ?? null : undefined;
  // a number this device shows is approved on the PC, or on a device already connected to it, which picks it out of
  // three; one typed from the PC's screen, and a first join, are the PC's alone to approve
  const pcOnly = state.kind === "compare" && (state.typed === true || state.approveOn !== undefined);
  const approveWait = state.kind !== "compare" || !state.confirmed ? null
    : pcOnly ? t("Approve this device on {name} within 90 seconds to finish.", { name: pc })
    : t("Approve this device on {name}, or from a device you already use, within 90 seconds to finish.", { name: pc });
  const statusText = state.kind === "code-looking" ? t("Looking for the PC…") : state.kind === "connecting" ? (state.approved ? t("Approved. {name} opens in a moment.", { name: pc }) : t("Connecting to {name}…", { name: pc }))
    : approveWait !== null ? approveWait
    : state.kind === "outdated" && state.update.phase === "reading" ? t("Checking {name}…", { name: pc })
    : state.kind === "outdated" && state.update.phase === "installing" ? (progress ? `${progress.step}: ${t(progress.label)}` : t("Asking the PC to update…"))
    : state.kind === "outdated" && state.update.phase === "restarting" ? t("Waiting for {name} to restart…", { name: pc }) : null;
  // the press removes the button that had the focus: the heading of what follows takes it, so a keyboard keeps its place
  const pressedTitle = useRef<HTMLHeadingElement>(null);
  const pressed = state.kind === "compare" && state.confirmed;
  useEffect(() => {
    if (pressed && (document.activeElement === null || document.activeElement === document.body)) pressedTitle.current?.focus();
  }, [pressed]);
  const announcedStatus = useAnnouncedText(statusText);

  return (
    <>
      <div className="visually-hidden" role="status">{announcedStatus}</div>
      {state.kind === "ready" && onOpenPc && <ReadyCheckpoint open={onOpenPc} cancel={onCancel} state={state} retry={onRetry} />}
      {state.kind === "list" && account === null && (
        <>
          {/* the action on the whole list sits on its title's own line, at the end */}
          <div className="relay-shell-head flex min-h-[var(--control-h)] items-center justify-between gap-3 [&>.relay-shell-title]:m-0 [&>.relay-shell-title]:min-w-0">
            <h1 className={TITLE_CLASS}>{t("Your PCs")}</h1>
            {onCheckPcs && <CheckPcsButton status={pcStatus ?? new Map()} onCheck={onCheckPcs} />}
          </div>
          <ul className="relay-shell-pcs mt-2 mb-4 list-none border-t border-border p-0">
            {state.devices.map((device) => {
              const status = pcStatus?.get(device.server_id);
              return (
                <li key={device.server_id} className="border-b border-border">
                  {/* with no network the line above this list says so (useOffline) */}
                  <a className="relay-shell-pc flex min-h-[var(--touch-target)] items-center gap-3 py-2 text-md font-medium text-text-strong no-underline hover:text-accent" href={serverScopePath(device.server_id)} onClick={followUnlessOffline(serverScopePath(device.server_id), () => {})}>
                    <span className="account-pc-text flex min-w-0 flex-1 flex-col">
                      <span className="relay-shell-pc-name min-w-0 flex-1 wrap-anywhere">{device.name ?? t("Unnamed PC")}</span>
                      {status && <PcStatusLine row={pcRow({ probe: status })} />}
                    </span>
                    <ChevronRight className="relay-shell-pc-glyph size-[var(--icon-size)] flex-none text-text-dim" aria-hidden="true" />
                  </a>
                </li>
              );
            })}
          </ul>
          <p className={COPY_CLASS}>{t("To add another PC, open Settings → PCs & devices on it and scan the QR code.")}</p>
          <div className={ACTIONS_CLASS}><button type="button" className="btn" onClick={onCodeStart}>{t("Pair with a code")}</button></div>
        </>
      )}
      {(state.kind === "code-entry" || state.kind === "code-looking") && (
        <CodeEntry failure={state.kind === "code-entry" ? state.failure : null} looking={state.kind === "code-looking"} onSubmit={onCodeSubmit} back={<button type="button" className="btn" onClick={onCancel}>{t("Cancel")}</button>} />
      )}
      {state.kind === "code-compare" && (
        <>
          <h1 className={TITLE_CLASS}>{t("Does {name}'s screen show this ID?", { name: pc })}</h1>
          <p className={COPY_CLASS}>{t("The PC shows its ID under the code. Pair only if every group matches. On older versions, check Settings → Devices and PCs → Connected to this PC, or go back and use a code from Settings → Agents → Setup guide → Other ways → Show a code to type.")}</p>
          <p className="relay-shell-code-id my-4"><KeyId id={state.offer.server_id} label={t("ID of the PC this code found")} /></p>
          <div className={ACTIONS_CLASS}><button type="button" className="btn btn-primary" onClick={onCodeMatch}>{t("It matches")}</button><button type="button" className="btn" onClick={onCancel}>{t("Cancel")}</button></div>
        </>
      )}
      {state.kind === "confirm" && <PairConfirm state={state} pc={pc} onPair={onPair} />}
      {/* the frame's Back cancels a connecting pairing */}
      {state.kind === "connecting" && state.pairing && (
        <>
          <SheepMascot screen="connecting" size={56} badge />
          <h1 className={TITLE_CLASS}>{t("Connecting to {name}…", { name: pc })}</h1>
          {state.approved && <p className={COPY_CLASS}>{t("Approved. {name} opens in a moment.", { name: pc })}</p>}
          {state.keyFingerprint === undefined ? <PcCard name={pc} /> : <KeyFingerprintWait pc={pc} fingerprint={state.keyFingerprint} />}
        </>
      )}
      {state.kind === "connecting" && !state.pairing && (
        <>
          <h1 className={TITLE_CLASS}>{t("Connecting to {name}…", { name: pc })}</h1>
          {state.waiting === true || state.hold !== undefined ? <JoinWait pc={pc} retryAt={state.unseenRetryAt} /> : <div className={WAIT_CLASS}><div className="boot-spinner" aria-hidden="true" /></div>}
          <div className={ACTIONS_CLASS}><button type="button" className="btn" onClick={onCancel}>{t("Cancel")}</button></div>
        </>
      )}
      {state.kind === "compare" && state.typed && !state.confirmed && (
        state.wrong ? (
          <>
            <h1 className={TITLE_CLASS}>{t("That is not the number {name} shows", { name: pc })}</h1>
            <p className={COPY_CLASS}>{t("Nothing was added. Tap the PC again to compare a new number, and type the one its own screen shows.")}</p>
            <div className={ACTIONS_CLASS}>{retry}<button type="button" className="btn" onClick={onCancel}>{t("Back")}</button></div>
          </>
        ) : <TypedDigits pc={pc} challenge={state.challenge} onSubmit={onMatch} cancel={<button type="button" className="btn" onClick={onCancel}>{t("Cancel")}</button>} />
      )}
      {/* until this phone says the numbers match the pairing waits on its press; after it, only on the approval */}
      {state.kind === "compare" && !(state.typed && !state.confirmed) && (
        <>
          <SheepMascot screen="waiting" size={56} badge />
          <h1 className={TITLE_CLASS} ref={pressedTitle} tabIndex={-1}>{state.approveOn !== undefined ? approveOnLine(t, state.approveOn) : state.confirmed ? (pcOnly ? t("Approve on the PC if it shows the same number") : t("Approve if you see the same number")) : t("Does {name} show this number?", { name: pc })}</h1>
          {!state.confirmed && <p className={COPY_CLASS}>{t("If they match, approve this device on {name}, or from a device you already use.", { name: pc })}</p>}
          <div className="relay-step-cards mt-6 flex flex-col gap-3">
            <div className="relay-step-card relay-step-number flex min-w-0 flex-col items-start gap-2 rounded-lg border border-border bg-panel px-4 py-5">
              {/* a typed comparison's digits are only on the PC's screen: the card keeps the 90 seconds line alone */}
              {!state.typed && <p className="relay-shell-digits m-0 text-start font-mono text-pairing font-semibold tracking-[var(--tracking-code)] tabular-nums text-text-strong" aria-label={state.digits.split("").join(" ")}>{`${state.digits.slice(0, 3)} ${state.digits.slice(3)}`}</p>}
              {approveWait !== null && state.approveOn === undefined && <p className="relay-shell-detail m-0 text-sm wrap-anywhere text-text-dim">{approveWait}</p>}
            </div>
          </div>
          <div className={ACTIONS_CLASS}>{!state.confirmed && <button type="button" className="btn btn-primary" onClick={() => onMatch()}>{t("The numbers match")}</button>}<button type="button" className="btn relay-step-quiet min-h-[var(--touch-target)] w-auto self-center border-0 bg-transparent text-sm text-text-dim forced-colors:border" onClick={onCancel}>{t("Cancel")}</button></div>
        </>
      )}
      {state.kind === "failed" && failure !== null && pairSignIn !== undefined && onSignIn && (
        <div className="relay-shell-pair-signin flex flex-1 flex-col [&_.account-providers]:gap-2 [&_.account-sign-in]:mt-5">
          <h1 className="relay-shell-hero m-0 flex flex-col items-center text-display leading-[var(--lh-tight)] font-semibold tracking-[var(--tracking-tight)] wrap-anywhere text-text-strong"><span>{t("Your PCs, anywhere.")}</span>{" "}<span className="relay-shell-hero-quiet text-text-dim">{t("Sign in to your Ovis account")}</span></h1>
          <AccountSignIn nameOnly onSignIn={onSignIn} error={pairSignIn?.kind === "signed-out" ? pairSignIn.error : null} busy={pairSignIn?.kind === "signing-in"}
            busyProvider={pairSignIn?.kind === "signing-in" ? (pairSignIn.provider ?? null) : null} failedProvider={pairSignIn?.kind === "signed-out" ? (pairSignIn.provider ?? null) : null}
            {...(accountProviders ? { providers: accountProviders } : {})} />
          <AgreementLine />
          {failure.detail !== null && <p className={DETAIL_CLASS}><code>{failure.detail}</code></p>}
          {back && <div className={`${ACTIONS_CLASS} relay-shell-quiet`}>{back}</div>}
        </div>
      )}
      {state.kind === "failed" && failure !== null && pairSignIn === undefined && (
        <>
          {state.pairing && <SheepMascot screen="refused" size={56} badge />}
          <h1 className={TITLE_CLASS}>{failure.title}</h1>
          {failure.copy && <p className={COPY_CLASS}>{failure.copy}</p>}
          {failure.detail !== null && <p className={DETAIL_CLASS}><code>{failure.detail}</code></p>}
          {state.failure === "identity-changed" ? (
            <>
              {state.mismatch && <KeyIds mismatch={state.mismatch} named="paired" />}
              <div className={ACTIONS_CLASS}><button type="button" className="btn btn-danger" onClick={onForget}>{t("Forget this PC")}</button>{back}</div>
            </>
          ) : (failure.retry || back || other) && <div className={ACTIONS_CLASS}>{failure.retry && retry}{other}{back}</div>}
        </>
      )}
      {state.kind === "outdated" && (
        <>
          <h1 className={TITLE_CLASS}>{t("Update Ovis on {name}", { name: pc })}</h1>
          <p className={COPY_CLASS}>{t("{name} runs Ovis {version}; this app needs {min} or newer.", { name: pc, version: state.serverVersion, min: state.minVersion })}</p>
          {state.update.phase === "reading" && <div className={WAIT_CLASS}><div className="boot-spinner" aria-hidden="true" /><p className={DETAIL_CLASS}>{t("Checking {name}…", { name: pc })}</p></div>}
          {state.update.phase === "offer" && <><p className={`${COPY_CLASS} relay-shell-more mt-3`}>{t("Update it from here: the PC installs the latest release and restarts Ovis, then this app reconnects.")}</p><div className={ACTIONS_CLASS}><button type="button" className="btn btn-primary" onClick={onUpdate}>{t("Update now")}</button>{back}</div></>}
          {state.update.phase === "manual" && <><p className={`${COPY_CLASS} relay-shell-more mt-3`}>{t("Its Ovis does not update itself. On the PC, run the installer:")}</p><CopyableCommand command={INSTALLER_COMMAND} /><p className={`${COPY_CLASS} relay-shell-more mt-3`}>{t("Or, for the herdr plugin, reinstall it and restart Ovis:")}</p><CopyableCommand command={PLUGIN_COMMANDS} /><div className={ACTIONS_CLASS}>{retry}{back}</div></>}
          {state.update.phase === "installing" && <div className={WAIT_CLASS}><div className="boot-spinner" aria-hidden="true" /><p className={DETAIL_CLASS}>{progress ? `${progress.step}: ${t(progress.label)}` : t("Asking the PC to update…")}</p></div>}
          {state.update.phase === "restarting" && <div className={WAIT_CLASS}><div className="boot-spinner" aria-hidden="true" /><p className={DETAIL_CLASS}>{t("Waiting for {name} to restart…", { name: pc })}</p></div>}
          {state.update.phase === "failed" && <><p className={`${COPY_CLASS} relay-shell-more mt-3`}>{t("The update did not finish.")}</p>{state.update.detail !== null && <p className={DETAIL_CLASS}><code>{state.update.detail}</code></p>}<div className={ACTIONS_CLASS}><button type="button" className="btn btn-primary" onClick={onUpdate}>{t("Update now")}</button>{back}</div></>}
        </>
      )}
      {state.kind === "app-outdated" && (
        <>
          <h1 className={TITLE_CLASS}>{t("Update the app")}</h1>
          <p className={COPY_CLASS}>{t("{name} needs a newer version of this app.", { name: pc })}</p>
          <div className={ACTIONS_CLASS}>
            {state.platform !== null && <ExternalLink kind="link" className="btn btn-primary" href={STORE_PAGES[state.platform]}>{t("Open the store")}</ExternalLink>}
            {back ?? <button type="button" className="btn btn-ghost" onClick={onCancel}>{t("Back")}</button>}
          </div>
        </>
      )}
      {state.kind === "forged" && (
        <>
          <h1 className={TITLE_CLASS}>{t("This link is not {name}'s", { name: pc })}</h1>
          <p className={COPY_CLASS}>{t("It carries a key that is not this PC's, so this device will not pair with it. To pair, scan a new QR code on the PC itself.")}</p>
          {state.mismatch && <KeyIds mismatch={state.mismatch} named="link" />}
          {back && <div className={ACTIONS_CLASS}>{back}</div>}
        </>
      )}
      {state.kind === "forgotten" && (
        <>
          <h1 className={TITLE_CLASS}>{t("This phone forgot {name}", { name: pc })}</h1>
          <p className={COPY_CLASS}>{t("The link you opened carried a different key, so it is not used to pair again. To pair, scan a new QR code on the PC itself.")}</p>
          {back && <div className={ACTIONS_CLASS}>{back}</div>}
        </>
      )}
      {/* final, with the PC's name: only the person tries again (DESIGN 2.3, the guard on 4012) */}
      {state.kind === "offer-changed" && (
        <>
          <h1 className={TITLE_CLASS} data-offer-changed={state.path}>{state.path === "relay" ? t("Connection blocked: the relay changed the security offer") : t("Connection blocked: the network changed the security offer")}</h1>
          <p className={COPY_CLASS}>{state.path === "relay"
            ? t("This device did not connect to {name}: the relay edited the security offer on its way, and no direct path to {name} connected either. No session was opened on this connection. Try again later, or from another network.", { name: pc })
            : t("This device did not connect to {name}: something on this network edited the security offer on its way. No session was opened on this connection. Try again from another network.", { name: pc })}</p>
          <PcCard name={pc} />
          <div className={ACTIONS_CLASS}>{retry}{back}</div>
        </>
      )}
      {iosTab && scoped && <p className="relay-shell-hint mt-5 mb-0 border-t border-border pt-3 text-sm leading-[var(--lh-base)] text-text-dim">{t("Add to Home Screen to stay paired: Safari may clear this page's storage after a week without a visit.")}</p>}
    </>
  );
}

/** The field a code is typed in, kept in the input itself: secret input stays in the DOM, never in React state, a draft, a queue or a retry. */
export function CodeEntry({ failure, looking = false, onSubmit, back, titleTag: Title = "h1", titleId, formId, omitHeading = false }: { readonly failure: TypedCodeFailure | null; readonly looking?: boolean | undefined; readonly onSubmit: (code: string) => void; readonly back?: ReactNode; readonly titleTag?: "h1" | "h2" | undefined; readonly titleId?: string | undefined; readonly formId?: string | undefined; readonly omitHeading?: boolean | undefined }) {
  const t = useT(), id = useId(), label = t("Code from the PC");
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!looking) onSubmit((event.currentTarget.elements.namedItem("code") as HTMLInputElement).value);
  };
  return (
    <>
      {!omitHeading && <Title className={TITLE_CLASS} id={titleId}>{t("Pair with a code")}</Title>}
      <p className={COPY_CLASS}>{t("On the PC, open Settings → PCs & devices → Add a connection → Ovis relay and type the code it shows.")}</p>
      <form id={formId} className="relay-shell-code-form mt-3 flex flex-col gap-2" onSubmit={submit}>
        <label className="relay-shell-field-label block text-start text-sm font-medium text-text-strong" htmlFor={`${id}-code`}>{label}</label>
        <input id={`${id}-code`} name="code" className={CODE_INPUT_CLASS} aria-label={label} placeholder="XXXXX-XXXXX" disabled={looking} autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={32} required autoFocus onInput={typePairCode} onCompositionEnd={endPairCodeComposition} />
        {failure !== null && <p className="account-error" role="alert">{codeFailureText(t, failure)}</p>}
        {back !== undefined && <div className={ACTIONS_CLASS}><button type="submit" className="btn btn-primary" aria-busy={looking ? "true" : undefined} disabled={looking}>{looking ? t("Looking for the PC…") : t("Pair")}</button>{back}</div>}
      </form>
    </>
  );
}

export function PairQrDialog({ state, onCodeStart, onCodeSubmit, onCodeMatch, onCancel, onClose }: {
  readonly state: RelayShellState; readonly onCodeStart: () => void; readonly onCodeSubmit: (code: string) => void;
  readonly onCodeMatch: () => void; readonly onCancel: () => void; readonly onClose: () => void;
}) {
  const t = useT(), titleId = useId(), codeFormId = `${titleId}-code-form`, phone = useMediaQuery(SHEET_QUERY);
  const inCode = state.kind === "code-entry" || state.kind === "code-looking" || state.kind === "code-compare", looking = state.kind === "code-looking";
  const close = (): void => { if (inCode) onCancel(); onClose(); };
  const pc = state.kind === "code-compare" ? (state.offer.name ?? t("this PC")) : t("this PC");
  const mode = state.kind === "code-entry" || state.kind === "code-looking" ? "code" : state.kind === "code-compare" ? "compare" : "qr";
  const title = mode === "code" ? t("Pair with a code") : mode === "compare" ? t("Does {name}'s screen show this ID?", { name: pc }) : t("Scan the QR code on your PC");
  const secondary = mode === "qr" ? <button key="back" type="button" className="btn" onClick={close}>{t("Back")}</button> : <button key="cancel" type="button" className="btn" onClick={close}>{t("Cancel")}</button>;
  const primary = mode === "code"
    ? <button key="pair" type="submit" form={codeFormId} className="btn btn-primary" data-sheet-primary aria-busy={looking ? "true" : undefined} disabled={looking}>{looking ? t("Looking for the PC…") : t("Pair")}</button>
    : mode === "compare"
      ? <button key="match" type="button" className="btn btn-primary" data-sheet-primary onClick={onCodeMatch}>{t("It matches")}</button>
      : <button key="code" type="button" className="btn btn-primary" data-sheet-primary onClick={onCodeStart}>{t("Pair with a code")}</button>;
  return (
    <UiDialog open onClose={close} className={SHEET_CLASS} aria-labelledby={titleId} tabIndex={-1} data-pair-dialog={mode}>
      <header className="modal-header add-pc-head block border-b-0 px-5 pt-4 pb-0"><UiDialogTitle id={titleId}>{title}</UiDialogTitle></header>
      <UiDialogBody className="add-pc-body flex flex-col gap-4">
        {mode === "code" ? (
          <CodeEntry omitHeading formId={codeFormId} failure={state.kind === "code-entry" ? state.failure : null} looking={looking} onSubmit={onCodeSubmit} />
        ) : mode === "compare" && state.kind === "code-compare" ? (
          <>
            <p className={COPY_CLASS}>{t("The PC shows its ID under the code. Pair only if every group matches. On older versions, check Settings → Devices and PCs → Connected to this PC, or go back and use a code from Settings → Agents → Setup guide → Other ways → Show a code to type.")}</p>
            <p className="relay-shell-code-id my-4"><KeyId id={state.offer.server_id} label={t("ID of the PC this code found")} /></p>
          </>
        ) : (
          <p className={COPY_CLASS}>{t("On the PC, open Settings → PCs & devices → Add a connection → Ovis relay and scan the QR code.")}</p>
        )}
      </UiDialogBody>
      <UiDialogFooter className={FOOTER_CLASS}>{phone ? <>{primary}{secondary}</> : <>{secondary}{primary}</>}</UiDialogFooter>
    </UiDialog>
  );
}

/** A completed pairing owns its transport until Open PC or Cancel, including in continued scope. */
export function ReadyCheckpoint({ open, cancel, state, retry }: { readonly open: () => void; readonly cancel: () => void; readonly state?: Extract<RelayShellState, { kind: "ready" }>; readonly retry?: () => void }) {
  const t = useT(), title = useId(), surface = useFocusTrap<HTMLDivElement>(true);
  const latestCancel = useRef(cancel); latestCancel.current = cancel;
  usePhoneSheetBack(() => { latestCancel.current(); });
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => { if (event.key === "Escape") { event.preventDefault(); cancel(); } };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [cancel]);
  return (
    <div className="modal-scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) cancel(); }}>
      <div ref={surface} className={`modal ${SHEET_CLASS}`} role="dialog" aria-modal="true" aria-labelledby={title} tabIndex={-1} data-add-pc-phase="ready">
        <header className="modal-header flex items-center gap-2 border-b border-border px-5 py-4"><h2 id={title} className="modal-title m-0 flex-1 text-lg font-semibold text-text-strong" role="status">{t("Ready")}</h2></header>
        {state && <div className="modal-body min-h-0 flex-1 overflow-y-auto px-5 py-4"><p className={COPY_CLASS}>{t("{name} is ready to open on this device.", { name: state.name ?? t("this PC") })}</p><EnrollmentStatus state={state.enrollment} {...(retry ? { retry } : {})} /></div>}
        <footer className="modal-footer flex justify-end gap-2 border-t border-border px-5 py-3 [&_.btn-primary]:min-w-[var(--btn-submit-min-w)]"><button type="button" className="btn" onClick={cancel}>{t("Cancel")}</button><button type="button" className="btn btn-primary" onClick={open}>{t("Open PC")}</button></footer>
      </div>
    </div>
  );
}
