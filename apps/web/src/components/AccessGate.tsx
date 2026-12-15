import "./AccessGate.css";

import { type FormEvent, useEffect, useRef, useState } from "react";

import { ApiError } from "@ovis/sdk/host";
import { authenticate, pairDevice } from "../lib/api.ts";
import { thisDeviceKind, thisDeviceLabel } from "../lib/phone.ts";
import type { AccessRefusal } from "../../../../packages/protocol/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { changePc, inNativeApp } from "../lib/nativeApp.ts";
import { userErrorMessage, type UserError } from "../lib/userError.ts";


export interface AccessGateProps {
  reason: AccessRefusal | null;
  /** the unconsumed address code to display; automatic submission must claim it first */
  initialCode: string;
  /** claim the address code before sending it, even if the request fails; empty means already consumed */
  consumePairCode: () => string;
  /** a successful pairing was followed by a health check that still refused this browser */
  pairingUnconfirmed: boolean;
  /** notify a caller tracking whether the successful pairing survives the next health check */
  onPaired?: () => void;
  /** Fires once the server set a cookie: the shell can mount, and every later fetch and the WebSocket carry it. */
  onUnlocked: () => void;
}

/**
 * Sign-in screen rendered instead of the shell while the server does not know this
 * browser. Pairing is the usual way in: a six-digit code the owner started on the PC
 * (Settings → Devices), typed once, or carried by the QR code's address. The shared
 * token stays as the other way. Nothing is stored here: the server answers with an
 * HttpOnly cookie either way.
 */
export function AccessGate(props: AccessGateProps) {
  // Older locked PCs refuse pairing. Do not mount the form or claim a QR code.
  return props.reason === "locked" ? <LockedGate /> : <PairingGate {...props} />;
}

const SCREEN_CLS = "access-gate-screen grid place-items-center bg-bg";
const CARD_CLS =
  "access-gate flex flex-col items-stretch w-[min(100%,calc(var(--sidebar-w)+2*var(--space-6)))] m-0 p-[var(--space-6)] bg-surface-raised border border-border contrast-more:border-border-contrast rounded-md";
const MARK_CLS = "access-gate-mark block w-[calc(var(--mark-size)*2)] h-[calc(var(--mark-size)*2)] mb-[var(--space-4)] rounded-md";
const COPY_CLS = "access-gate-copy m-0 mb-[var(--space-5)] text-md text-text-dim";
const LABEL_CLS = "access-gate-label mb-[var(--space-1)] text-sm font-medium text-text";
const INPUT_CLS =
  "access-gate-input appearance-none w-full h-[var(--control-h)] pointer-coarse:h-[var(--touch-target)] px-[var(--space-3)] bg-elevated border border-border-input contrast-more:border-border-contrast aria-[invalid=true]:border-status-blocked rounded-sm text-text-strong font-[inherit] transition-[border-color] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]";
const SUBMIT_CLS =
  "access-gate-submit mt-[var(--space-3)] h-[var(--control-h)] pointer-coarse:h-[var(--touch-target)] px-[var(--space-4)] bg-accent border border-accent rounded-sm text-bg text-md font-semibold cursor-pointer transition-[background-color,border-color,opacity] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none hover:bg-[color-mix(in_srgb,var(--accent)_88%,var(--text-strong))] hover:border-[color-mix(in_srgb,var(--accent)_88%,var(--text-strong))] active:bg-[color-mix(in_srgb,var(--accent)_80%,var(--bg))] active:border-[color-mix(in_srgb,var(--accent)_80%,var(--bg))] disabled:opacity-60 disabled:cursor-progress";
const ERROR_CLS =
  "access-gate-error mt-[var(--space-3)] mb-0 py-[var(--space-2)] px-[var(--space-3)] border border-status-blocked rounded-sm bg-danger-tint text-sm text-danger-text [overflow-wrap:anywhere]";
const REFUSED_CLS =
  "access-gate-refused m-0 mb-[var(--space-3)] py-[var(--space-2)] px-[var(--space-3)] border border-border-strong contrast-more:border-border-contrast rounded-sm bg-elevated text-sm text-text";

function LockedGate() {
  const t = useT();
  return (
    <main className={SCREEN_CLS}>
      <div className={CARD_CLS}>
        <img src="/icons/icon-192.png?v=sheep2" alt="" width="44" height="44" className={MARK_CLS} />
        <p className={COPY_CLS} role="status">{t("This PC is not ready to connect.")}</p>
      </div>
    </main>
  );
}

function PairingGate({ reason, initialCode, consumePairCode, pairingUnconfirmed, onPaired, onUnlocked }: AccessGateProps) {
  const t = useT();
  const codeRef = useRef<HTMLInputElement | null>(null);
  const tokenRef = useRef<HTMLInputElement | null>(null);
  const [code, setCode] = useState(initialCode);
  // the token lives in its field alone, read at submit and cleared once it unlocked (G-108)
  const [submitting, setSubmitting] = useState<"code" | "token" | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const [codeShort, setCodeShort] = useState(false);
  const scanned = useRef(code.length === 6);

  const pair = async (value: string): Promise<void> => {
    if (submitting) return;
    setSubmitting("code");
    setError(null);
    try {
      await pairDevice(value, thisDeviceLabel(), thisDeviceKind());
      onPaired?.();
      onUnlocked();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? { message: t("That code is wrong, used up or expired. Start a new pairing on the PC."), detail: null } : userErrorMessage(err));
      setSubmitting(null);
      codeRef.current?.select();
    }
  };

  useEffect(() => {
    if (!scanned.current) return;
    scanned.current = false;
    // the address code goes once: a failed attempt leaves an empty field, not a spent code to send again
    setCode("");
    const value = consumePairCode();
    if (value) void pair(value);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submitCode = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (code.length !== 6) { setCodeShort(true); codeRef.current?.focus(); return; }
    void pair(code);
  };

  const submitToken = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting) return;
    const token = tokenRef.current?.value ?? "";
    if (token === "") { tokenRef.current?.focus(); return; }
    setSubmitting("token");
    setError(null);
    try {
      await authenticate(token);
      if (tokenRef.current) tokenRef.current.value = "";
      onUnlocked();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? { message: t("Token does not match."), detail: null } : userErrorMessage(err));
      setSubmitting(null);
      tokenRef.current?.select();
    }
  };

  return (
    <main className={SCREEN_CLS}>
      <div className={CARD_CLS} data-testid="token-gate">
        <img src="/icons/icon-192.png?v=sheep2" alt="" width="44" height="44" className={MARK_CLS} />
        <h1 id="access-gate-title" className="access-gate-title m-0 mb-[var(--space-1)] text-lg font-bold tracking-[var(--tracking-tight)] leading-[var(--lh-tight)] text-text-strong">
          {t(reason === "token_required" ? "Unlock" : "Pair this device")}
        </h1>
        {reason === "tailnet_blocked" && (
          <p className={REFUSED_CLS} role="status">{t("This device was removed on the PC, so your Tailscale login no longer lets it in. Allow it on the PC's own screen, or pair it with a code.")}</p>
        )}
        {reason === "other_user" && (
          <p className={REFUSED_CLS} role="status">{t("Tailscale says this device belongs to someone other than this PC's owner. The owner can still let it in with a pairing code.")}</p>
        )}
        <p className={COPY_CLS}>
          {t(reason === "token_required" ? "This server requires an access token or a pairing code." : "Pair this device with a code from the PC: Settings → PCs & devices there, or the pair command in its terminal.")}
        </p>
        <form aria-labelledby="access-gate-title" onSubmit={submitCode}>
          <label className={LABEL_CLS} htmlFor="access-gate-code">{t("Pairing code")}</label>
          <input
            ref={codeRef}
            id="access-gate-code"
            className={`${INPUT_CLS} font-mono text-xl tracking-[0.25em] text-center`}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={7}
            placeholder="000 000"
            autoFocus
            aria-invalid={codeShort || (error !== null && submitting !== "token")}
            aria-describedby={codeShort ? "access-gate-code-error" : error !== null ? "access-gate-error" : undefined}
            value={code}
            onChange={(event) => { setCodeShort(false); setCode(event.target.value.replace(/\D/g, "").slice(0, 6)); }}
          />
          {codeShort && <p id="access-gate-code-error" className={ERROR_CLS} role="alert">{t("Enter all 6 digits of the pairing code.")}</p>}
          <button type="submit" className={SUBMIT_CLS} disabled={submitting !== null}>
            {t(submitting === "code" ? "Pairing…" : "Pair this device")}
          </button>
        </form>
        <details className="access-gate-alt mt-[var(--space-4)] text-sm text-text-dim">
          <summary className="flex items-center min-h-[var(--pointer-target)] pointer-coarse:min-h-[var(--touch-target)] cursor-pointer text-text">{t("Have an access token instead?")}</summary>
          <form onSubmit={(event) => void submitToken(event)}>
            <label className={`${LABEL_CLS} block mt-[var(--space-3)]`} htmlFor="access-gate-token">{t("Access token")}</label>
            <input
              ref={tokenRef}
              id="access-gate-token"
              className={`${INPUT_CLS} text-[length:var(--fs-input)]`}
              type="password"
              name="token"
              autoComplete="current-password"
              inputMode="text"
            />
            <button type="submit" className={SUBMIT_CLS} disabled={submitting !== null}>
              {t(submitting === "token" ? "Unlocking…" : "Unlock")}
            </button>
          </form>
        </details>
        {pairingUnconfirmed && error === null && (
          <p className={ERROR_CLS} role="alert">{t("Could not confirm this browser is paired. Check that cookies are enabled, then try again.")}</p>
        )}
        {error !== null && (
          <p id="access-gate-error" className={ERROR_CLS} role="alert">{error.message}{error.detail !== null && <><br /><code>{error.detail}</code></>}</p>
        )}
        {inNativeApp() && (
          <p className={COPY_CLS}><button type="button" className="btn" onClick={() => void changePc()}>{t("Change PC")}</button></p>
        )}
      </div>
    </main>
  );
}
