import { useId, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Monitor } from "lucide-react";

import { STORE_PAGES } from "../../../../next/bridge/lib/appShell.ts";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { useT } from "../lib/i18n.ts";
import { ExternalLink } from "../../../../next/bridge/lib/externalLink.ts";
import { useResolvedLanguage } from "../lib/settingsSelectors.ts";
import type { KeyMismatch, RelayShellState } from "../../../../next/bridge/lib/relay/shellState.ts";
import { serverScopePath } from "../../../../next/bridge/lib/shellMode.ts";
import { describeUpdate } from "../lib/updateProgress.ts";
import { useAnnouncedText } from "../lib/useAnnouncedText.ts";
import { followUnlessOffline } from "../lib/useOffline.ts";
import { pcRow } from "../lib/relay/pcRow.ts";
import { AccountSignIn, CheckPcsButton, PcStatusLine } from "./AccountPcs.tsx";
import { JoinWait } from "./JoinWait.tsx";
import { KeyId } from "./KeyId.tsx";
import { notReadyText, relayFailureText, reachFailure } from "./relayFailureText.ts";
import type { RelayShellProps } from "./RelayShell.tsx";
import { SheepMascot } from "./SheepMascot.tsx";
import { EnrollmentStatus } from "./EnrollmentStatus.tsx";
import { UiDialog, UiDialogBody, UiDialogFooter, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";

const TITLE_CLASS = "relay-shell-title m-0 mb-2 text-lg leading-[var(--lh-tight)] font-semibold tracking-[var(--tracking-tight)] wrap-anywhere text-text-strong";
const COPY_CLASS = "relay-shell-copy m-0 text-md leading-[var(--lh-base)] text-text-dim text-pretty";
const DETAIL_CLASS = "relay-shell-detail mt-3 mb-0 text-xs wrap-anywhere text-text-dim";
const WAIT_CLASS = "relay-shell-wait mt-4 mb-0 grid place-items-center";
const ACTIONS_CLASS = "relay-shell-actions mt-5 flex flex-col gap-2 [&_.btn]:h-auto [&_.btn]:min-h-[var(--touch-target)] [&_.btn]:w-full [&_.btn]:min-w-0 [&_.btn]:py-2 [&_.btn]:text-center [&_.btn]:leading-[var(--lh-tight)] [&_.btn]:whitespace-normal [&_.btn]:wrap-anywhere";
const SHEET_CLASS = "add-pc-sheet [@media(min-width:641px)]:w-[min(100%,var(--relay-sheet-w))] focus:outline-none";
const FOOTER_CLASS = "add-pc-footer [@media(max-width:640px)]:flex-col [@media(max-width:640px)]:items-stretch [@media(max-width:640px)]:px-4 [@media(max-width:640px)]:py-3 [@media(max-width:640px)]:[&_.btn]:min-h-[var(--touch-target)] [@media(max-width:640px)]:[&_.btn]:w-full";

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
      {said === "unlisted" && (
        <details className="relay-step-details mt-4 text-sm text-text-dim [&>summary]:min-h-[var(--touch-target)] [&>summary]:cursor-pointer [&>summary]:leading-[var(--touch-target)] [&>summary]:text-text">
          <summary>{t("Details")}</summary>
          <p className="relay-shell-code-id my-4"><KeyId id={state.offer.server_id} label={t("ID of the PC this link names")} /></p>
        </details>
      )}
      {checking && said !== "own" && <p className={DETAIL_CLASS} role="status">{t("Checking your account…")}</p>}
      <div className={ACTIONS_CLASS}>
        <button type="button" className="btn btn-primary" disabled={checking} aria-busy={checking || undefined} onClick={onPair}>{said === "unlisted" ? t("Add and pair") : t("Pair")}</button>
      </div>
    </>
  );
}

function KeyFingerprintWait({ pc, fingerprint }: { readonly pc: string; readonly fingerprint: string }) {
  const t = useT();
  return (
    <div className="pending-keys mt-4 rounded-lg border border-border bg-panel p-4 text-center" role="status">
      <p className="m-0 text-sm text-text-dim">{t("Approve this device on {pc}'s screen", { pc })}</p>
      <p className="pending-key-fingerprint my-2 font-mono text-lg font-semibold tabular-nums tracking-[var(--tracking-caps)] text-text-strong">{fingerprint}</p>
      <p className="settings-hint m-0 text-xs text-text-dim">{t("The PC shows the same code.")}</p>
    </div>
  );
}

/**
 * What the card says on every screen but the front page (RelayShell draws My PCs and Add a PC itself): a pairing's steps,
 * a failure, an update, and the list of this device's pairings on a relay with no accounts.
 */
export function RelayShellCardContent({ props, other = null }: RelayShellCardContentProps) {
  const { state, pcStatus, onCheckPcs, scoped, iosTab, onPair, onRetry, onCancel, onBack, onForget, onUpdate, onOpenPc, onSignIn, accountProviders } = props;
  const t = useT();
  const account = (state.kind === "list" || state.kind === "empty") && onSignIn ? state.account ?? null : null;
  const name = state.kind === "confirm" ? state.offer.name ?? null
    : state.kind === "list" || state.kind === "empty" ? null : state.name;
  const pc = name ?? t("this PC");
  const back = scoped ? <button type="button" className="btn btn-ghost" onClick={onBack}>{t("Back")}</button> : null;
  const progress = state.kind === "outdated" && state.update.phase === "installing" ? describeUpdate({ phase: "building", step: state.update.step }) : null;
  // a PC that is off or could not be reached is checked again, in the words every list of PCs uses for it
  const unreached = state.kind === "failed" && reachFailure(state.failure);
  const retry = <button type="button" className="btn btn-primary" onClick={onRetry}>{unreached ? t("Check again") : t("Try again")}</button>;
  const failure = state.kind === "failed" ? relayFailureText(t, state.failure, pc, state.detail,
    !state.pairing && state.server_id ? pcStatus?.get(state.server_id) : undefined) : null;
  // a marked pairing that stopped for a sign-in signs in right here, and goes on after it without a new scan
  const pairSignIn = state.kind === "failed" && state.failure === "sign-in-first" && onSignIn ? state.account ?? null : undefined;
  const statusText = state.kind === "connecting" ? (state.approved ? t("Approved. {name} opens in a moment.", { name: pc }) : t("Connecting to {name}…", { name: pc }))
    : state.kind === "outdated" && state.update.phase === "reading" ? t("Checking {name}…", { name: pc })
    : state.kind === "outdated" && state.update.phase === "installing" ? (progress ? `${progress.step}: ${t(progress.label)}` : t("Asking the PC to update…"))
    : state.kind === "outdated" && state.update.phase === "restarting" ? t("Waiting for {name} to restart…", { name: pc }) : null;
  const announcedStatus = useAnnouncedText(statusText);

  return (
    <>
      <div className="visually-hidden" role="status">{announcedStatus}</div>
      {state.kind === "ready" && onOpenPc && <ReadyCheckpoint open={onOpenPc} cancel={onCancel} state={state} retry={onRetry} />}
      {state.kind === "list" && account === null && (
        <>
          <div className="relay-shell-head flex min-h-[var(--control-h)] items-center justify-between gap-3 [&>.relay-shell-title]:m-0 [&>.relay-shell-title]:min-w-0">
            <h1 className={TITLE_CLASS}>{t("Your PCs")}</h1>
            {onCheckPcs && <CheckPcsButton status={pcStatus ?? new Map()} onCheck={onCheckPcs} />}
          </div>
          <ul className="relay-shell-pcs mt-2 mb-4 list-none border-t border-border p-0">
            {state.devices.map((device) => {
              const status = pcStatus?.get(device.server_id);
              return (
                <li key={device.server_id} className="border-b border-border">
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
          {state.waiting === true || state.hold !== undefined || state.notReady !== undefined ? <JoinWait pc={pc} retryAt={state.unseenRetryAt} why={state.notReady && notReadyText(t, state.notReady, pc)} /> : <div className={WAIT_CLASS}><div className="boot-spinner" aria-hidden="true" /></div>}
          <div className={ACTIONS_CLASS}><button type="button" className="btn" onClick={onCancel}>{t("Cancel")}</button></div>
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
          <h1 className={TITLE_CLASS}>{state.platform === null ? t("This page is out of date") : t("Update the app")}</h1>
          <p className={COPY_CLASS}>{state.platform === null ? t("{name} runs a newer Ovis than this page. Reload the page to get the newest one.", { name: pc }) : t("{name} needs a newer version of this app.", { name: pc })}</p>
          <div className={ACTIONS_CLASS}>
            {state.platform === null ? <button type="button" className="btn btn-primary" onClick={onRetry}>{t("Reload the page")}</button>
              : <ExternalLink kind="link" className="btn btn-primary" href={STORE_PAGES[state.platform]}>{t("Open the store")}</ExternalLink>}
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

/** A completed pairing owns its transport until Open PC or Cancel, including in continued scope. */
export function ReadyCheckpoint({ open, cancel, state, retry }: { readonly open: () => void; readonly cancel: () => void; readonly state?: Extract<RelayShellState, { kind: "ready" }>; readonly retry?: () => void }) {
  const t = useT(), title = useId();
  return (
    <UiDialog open onClose={cancel} className={SHEET_CLASS} aria-labelledby={title} tabIndex={-1} data-add-pc-phase="ready">
      <UiDialogHeader>
        <UiDialogTitle id={title} role="status">{t("Ready")}</UiDialogTitle>
      </UiDialogHeader>
      {state && (
        <UiDialogBody>
          <p className={COPY_CLASS}>{t("{name} is ready to open on this device.", { name: state.name ?? t("this PC") })}</p>
          <EnrollmentStatus state={state.enrollment} {...(retry ? { retry } : {})} />
        </UiDialogBody>
      )}
      <UiDialogFooter className={FOOTER_CLASS}>
        <button type="button" className="btn" onClick={cancel}>{t("Cancel")}</button>
        <button type="button" className="btn btn-primary" onClick={open}>{t("Open PC")}</button>
      </UiDialogFooter>
    </UiDialog>
  );
}
