/**
 * Signs Claude Code or Codex in from the browser. The server runs the agent's own login on the PC in a
 * terminal of its own that no herdr pane shows (apps/host/services/usage/usage-login.ts), and this dialog follows it: it shows the page to open
 * (and Codex's one-time code), takes the code Claude's page shows and types it into the login, and says
 * how it ended. The CLI writes its own credentials; the code lives only in the input until it is sent.
 * Open terminal stops it and starts the same sign-in in a terminal tab instead; closing the dialog stops it.
 */
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Check, Copy, ExternalLink as ExternalLinkIcon, SquareTerminal, X } from "lucide-react";

import type { UsageLoginPrompt, UsageLoginRequest } from "../../../../packages/protocol/usage-login.ts";
import { ApiError } from "@ovis/sdk/host";
import { cancelUsageLogin, fetchUsageLoginAccounts, fetchUsageLoginPrompt, followUsageLogin, sendUsageLoginCode, startUsageLogin } from "../lib/api.ts";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { useT } from "../lib/i18n.ts";
import { followedOutcome, type SignInOutcome } from "../lib/signInOutcome.ts";
import { PROVIDER_NAME } from "../lib/usage.ts";
import { ExternalLink } from "../../../../next/bridge/lib/externalLink.ts";
import { Button } from "./ui/Button.tsx";
import { UiDialog, UiDialogBody, UiDialogFooter, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";

const PROMPT_POLL_MS = 1000;
/** Codex's device code lives 15 minutes; a login still open past this is left to its terminal */
const FOLLOW_MS = 16 * 60_000;
const READ_FAILURES_MAX = 3;

type Phase =
  | { kind: "starting" }
  | { kind: "confirm" }
  | { kind: "following"; login: string }
  | { kind: "ended"; outcome: SignInOutcome }
  | { kind: "failed"; message: string }
  | { kind: "handing-over" };

export function UsageSignInDialog({ request, onOpenTerminal, onSignedIn, onClose }: {
  readonly request: Extract<UsageLoginRequest, { provider: "claude" | "codex" }>;
  readonly onOpenTerminal: (paneId: string) => void;
  readonly onSignedIn?: () => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const provider = request.provider;
  const [replace, setReplace] = useState(false);
  const again = "account" in request || replace;
  const [phase, setPhase] = useState<Phase>({ kind: "starting" });
  const [prompt, setPrompt] = useState<UsageLoginPrompt | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);
  const before = useRef<readonly (string | null)[] | null>(null);
  const following = useRef<string | null>(null);
  const cancelling = useRef<Promise<void> | null>(null);
  const signedInRef = useRef(onSignedIn);
  signedInRef.current = onSignedIn;
  const codeInput = useRef<HTMLInputElement>(null);
  const sentRef = useRef(false);
  const answered = useRef(false);
  const surface = useRef<HTMLDivElement>(null);
  const title = t("Sign in to {provider}", { provider: provider === "claude" ? "Claude Code" : PROVIDER_NAME[provider] });

  // starts the login (again with `replace` once the user confirmed), after noting the sign-ins it may add to
  useEffect(() => {
    if (phase.kind !== "starting") return;
    const controller = new AbortController();
    void (async () => {
      try {
        before.current ??= (await fetchUsageLoginAccounts(provider, controller.signal)).accounts;
        const started = await followUsageLogin(replace && "default" in request ? { ...request, replace: true } : request, controller.signal);
        if (controller.signal.aborted) { void cancelUsageLogin(started.login_id).catch(() => undefined); return; }
        following.current = started.login_id;
        setPhase({ kind: "following", login: started.login_id });
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiError && cause.code === "account_confirmation_required") setPhase({ kind: "confirm" });
        // a CLI the browser cannot follow (an old Claude Code without `auth login`, a Codex without a device code)
        else if (cause instanceof ApiError && cause.code === "follow_unsupported") setPhase({ kind: "failed", message: t("This version signs in only in its terminal. Open it to finish.") });
        else setPhase({ kind: "failed", message: cause instanceof ApiError ? cause.detail : t("Could not start account sign-in") });
      }
    })();
    return () => controller.abort();
  }, [phase.kind, provider, replace, request, t]);

  const login = phase.kind === "following" ? phase.login : null;
  useEffect(() => {
    if (login === null) return;
    const controller = new AbortController();
    const until = Date.now() + FOLLOW_MS;
    let timer: number | undefined;
    let failures = 0;
    const look = async (): Promise<void> => {
      try {
        const next = await fetchUsageLoginPrompt(login, controller.signal);
        if (controller.signal.aborted) return;
        // a sent code the CLI moved on from; a prompt that comes back after that asks for the code again
        if (!next.wants_code) answered.current = true;
        else if (answered.current && sentRef.current) { sentRef.current = false; setSent(false); setCodeError(t("The sign-in asked for the code again. Paste it once more.")); }
        setPrompt(next);
        if (next.ended) {
          const after = next.succeeded === undefined ? (await fetchUsageLoginAccounts(provider, controller.signal)).accounts : [];
          window.dispatchEvent(new Event("herdr-usage-changed"));
          const outcome = followedOutcome(next, before.current ?? [], after, again);
          following.current = null;
          setPhase({ kind: "ended", outcome });
          if (outcome.kind === "signed-in") signedInRef.current?.();
          return;
        }
        failures = 0;
      } catch (cause) {
        if (controller.signal.aborted) return;
        failures += 1;
        if (failures >= READ_FAILURES_MAX || (cause instanceof ApiError && cause.status === 404)) {
          setPhase({ kind: "failed", message: cause instanceof ApiError ? cause.detail : t("Could not follow the sign-in. Choose Open terminal to try there.") });
          return;
        }
      }
      if (Date.now() > until) { setPhase({ kind: "failed", message: t("The sign-in is taking too long. Choose Open terminal to try there.") }); return; }
      timer = window.setTimeout(() => void look(), PROMPT_POLL_MS);
    };
    void look();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [login, provider, again, t]);

  const nextFocusTarget = (): HTMLElement | null =>
    surface.current?.querySelector<HTMLElement>(
      ".account-step-content input:not(:disabled), .account-step-content a[href], .account-step-content button:not(:disabled)",
    ) ?? surface.current;

  useLayoutEffect(() => {
    nextFocusTarget()?.focus();
  }, [phase.kind, prompt?.url, prompt?.wants_code]);

  const sendCode = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    // a form inside another (Add account's): its submit is this one's alone
    event.stopPropagation();
    const input = codeInput.current;
    if (login === null || input === null || sending) return;
    setSending(true); setCodeError(null);
    // the code is read from the input once and sent; nothing keeps it, not even a send that fails
    const code = input.value;
    input.value = "";
    void sendUsageLoginCode({ login, code }).then(() => { answered.current = false; sentRef.current = true; setSent(true); })
      .catch((cause: unknown) => setCodeError(cause instanceof ApiError ? cause.detail : t("Could not send the code")))
      .finally(() => setSending(false));
  };
  const copyCode = async (code: string): Promise<void> => {
    if (await copyText(code, null)) {
      setCopied(true);
      window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 1500);
    }
  };
  // the private sign-in still running, if any: closing the dialog in any way stops it
  const stopFollowing = (): Promise<void> => {
    if (cancelling.current !== null) return cancelling.current;
    const running = following.current;
    if (running === null) return Promise.resolve();
    cancelling.current = cancelUsageLogin(running).then(() => {
      if (following.current === running) following.current = null;
    }).finally(() => { cancelling.current = null; });
    return cancelling.current;
  };
  useEffect(() => {
    // the page itself going (a closed tab, a reload) stops it too: no dialog could reach it after
    const leaving = (): void => { void stopFollowing().catch(() => undefined); };
    window.addEventListener("pagehide", leaving);
    return () => { window.removeEventListener("pagehide", leaving); leaving(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const close = (): void => { void stopFollowing().catch(() => undefined); onClose(); };
  // Open terminal: the private sign-in stops and the same one starts in a terminal tab, which any device that
  // reads this PC's terminals can see; the user chose it
  const toTerminal = (): void => {
    setPhase({ kind: "handing-over" });
    // the tab takes the same home: it starts once the private sign-in has let go of it
    void stopFollowing().then(() => startUsageLogin(replace && "default" in request ? { ...request, replace: true } : request))
      .then((started) => onOpenTerminal(started.pane_id))
      .catch((cause: unknown) => setPhase({ kind: "failed", message: cause instanceof ApiError ? cause.detail : t("Could not start account sign-in") }));
  };
  const terminalOffered = phase.kind === "following" || phase.kind === "failed";

  let body;
  switch (phase.kind) {
    case "starting":
      body = <p className="settings-hint" role="status">{t("Starting the sign-in on this PC…")}</p>;
      break;
    case "confirm":
      body = <div className="account-auth-form flex flex-col gap-4 min-w-0 [&_.input]:w-full [&_.input]:min-w-0">
        <p className="settings-hint m-0">{t("{agent} is already signed in on this PC. Continuing may replace that sign-in.", { agent: provider === "claude" ? "Claude Code" : PROVIDER_NAME[provider] })}</p>
        <Button variant="primary" onClick={() => { setReplace(true); setPhase({ kind: "starting" }); }}>{t("Continue")}</Button>
      </div>;
      break;
    case "following":
      body = prompt === null || prompt.url === null
        ? <p className="settings-hint m-0" role="status">{t("Waiting for {provider} to show its sign-in page…", { provider: PROVIDER_NAME[provider] })}</p>
        : <div className="account-auth-form usage-sign-in-steps flex flex-col items-start gap-4 min-w-0 [&_.input]:w-full [&_.input]:min-w-0">
          <div className="flex flex-col items-start gap-2 min-w-0">
            <p className="settings-hint m-0">{prompt.user_code !== null ? t("1. Open the sign-in page and sign in.") : t("Open the sign-in page and sign in.")}</p>
            <ExternalLink kind="sign-in" className="btn btn-primary usage-sign-in-open inline-flex items-center gap-2 no-underline [&_svg]:w-4 [&_svg]:h-4" href={prompt.url}><ExternalLinkIcon aria-hidden="true" />{t("Open sign-in page")}</ExternalLink>
            <span className="settings-hint usage-sign-in-host [overflow-wrap:anywhere]">{new URL(prompt.url).host}</span>
          </div>
          {prompt.user_code !== null && <div className="flex flex-col items-start gap-2 min-w-0">
            <p className="settings-hint m-0">{t("2. Enter this one-time code there:")}</p>
            <span className="usage-sign-in-code inline-flex items-center gap-2 [&_.btn_svg]:w-4 [&_.btn_svg]:h-4">
              <code className="font-mono tracking-[var(--tracking-code)] bg-input border [border-width:var(--hairline)] border-border-hairline rounded-md px-[var(--space-3)] py-[var(--space-2)] text-lg select-all">{prompt.user_code}</code>
              <Button variant="ghost" aria-label={t("Copy the code")} title={copied ? t("Copied") : t("Copy the code")} onClick={() => void copyCode(prompt.user_code!)}>{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}</Button>
            </span>
            <p className="settings-hint m-0" role="status">{t("Waiting for the page to approve it…")}</p>
          </div>}
          {prompt.wants_code && !sent && <form className="usage-sign-in-paste flex flex-col gap-3 self-stretch [&_.btn]:self-start" onSubmit={sendCode}>
            <div className="flex flex-col gap-1.5 min-w-0">
              <label className="settings-label" htmlFor="usage-sign-in-code">{t("Paste the code the page shows")}</label>
              <input ref={codeInput} className="input" id="usage-sign-in-code" name="code" autoComplete="off" spellCheck={false} required maxLength={2048} pattern="[A-Za-z0-9._~#\-]+" disabled={sending} />
              {codeError && <p className="settings-hint account-error m-0 text-status-blocked" role="alert">{codeError}</p>}
            </div>
            <Button variant="primary" type="submit" disabled={sending}>{sending ? t("Sending…") : t("Send code")}</Button>
          </form>}
          {(sent || (prompt.user_code === null && !prompt.wants_code)) && <p className="settings-hint m-0" role="status">{t("Finishing the sign-in…")}</p>}
        </div>;
      break;
    case "ended":
      body = <p className={`settings-hint${phase.outcome.kind === "not-signed-in" ? " account-error text-status-blocked" : ""}`} role={phase.outcome.kind === "not-signed-in" ? "alert" : "status"}>
        {phase.outcome.kind === "signed-in" ? (phase.outcome.account !== null ? t("Signed in as {account}.", { account: phase.outcome.account }) : t("Signed in."))
          : phase.outcome.kind === "finished" ? t("The sign-in finished.") : t("The sign-in ended without signing in. Try again, or sign in from a terminal.")}
      </p>;
      break;
    case "handing-over":
      body = <p className="settings-hint" role="status">{t("Starting the sign-in on this PC…")}</p>;
      break;
    case "failed":
      body = <p className="settings-hint account-error text-status-blocked" role="alert">{phase.message}</p>;
      break;
    default: { const unexpected: never = phase; throw new Error(String(unexpected)); }
  }

  return (
    <UiDialog
      open
      onClose={close}
      surfaceRef={surface}
      initialFocus={nextFocusTarget}
      tabIndex={-1}
      className="usage-account-dialog usage-sign-in-dialog"
      aria-labelledby="usage-sign-in-title"
    >
      <UiDialogHeader>
        <UiDialogTitle id="usage-sign-in-title">{title}</UiDialogTitle>
        <button className="icon-button" type="button" aria-label={t("Close")} onClick={close}><X size={18} aria-hidden="true" /></button>
      </UiDialogHeader>
      <UiDialogBody className="flex flex-col gap-4 min-w-0">
        <div className="account-step-content flex flex-col gap-4 min-w-0">{body}</div>
      </UiDialogBody>
      {(terminalOffered || phase.kind === "ended") && (
        <UiDialogFooter className="usage-sign-in-footer [&_.btn]:inline-flex [&_.btn]:items-center [&_.btn]:gap-2 [&_.btn_svg]:w-4 [&_.btn_svg]:h-4">
          {terminalOffered && <Button variant="ghost" onClick={toTerminal}><SquareTerminal aria-hidden="true" />{t("Open terminal")}</Button>}
          {(phase.kind === "ended" || phase.kind === "failed") && <Button variant="primary" onClick={close}>{t("Done")}</Button>}
        </UiDialogFooter>
      )}
    </UiDialog>
  );
}
