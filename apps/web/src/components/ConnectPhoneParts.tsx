/** Pieces the phone dialog's screens share: the sign-in link, the PC's address and scan button, and the relay and code routes a phone joins by. */
import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Check, Copy, RefreshCw, Smartphone } from "lucide-react";
import type { AccountProvider } from "../../../../packages/account/store.ts";
import { requestRelayOffer, startPairing } from "../lib/api.ts";
import type { RelayOffer } from "@ovis/sdk/host";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { useT } from "../lib/i18n.ts";
import { failureText, announcePairingCode, PAIRING_CODE_EVENT, type AnnouncedCode, type RelayState } from "../lib/useRelay.ts";
import type { PairingCode } from "../../../../packages/protocol/protocol.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { QrReveal, ShareLink } from "./PhonePanel.tsx";
import { QrCode } from "./QrCode.tsx";
import { openOwnOffer, RelayPairing, statusText } from "./RelayPanel.tsx";
import { CompactPair } from "./CompactPair.tsx";

/** a screen held in the hand: its own camera cannot scan it, so no QR code to scan with a phone is drawn on one (a narrow window on a PC still shows it) */
export const TOUCH_QUERY = "(pointer: coarse)";

/**
 * The QR code of a PC in an account: this PC's page in the hosted app (the Ovis app opens it), which signs in with
 * `provider` (this page's own sign-in, when it is that account's) and then joins the PC as a device of the account.
 * No code, key or token: whoever scans it still needs that account, and the PC's approval.
 */
export function signInLink(app: string, serverId: string, provider: AccountProvider | null): string {
  return `${new URL(app).origin}/s/${serverId}/${provider === null ? "" : `#sign-in=${provider}`}`;
}

/**
 * This PC's page in the hosted app (signInLink without a sign-in), the address its QR code opens, to paste in any
 * browser. Copying asks nothing of the PC; where the browser will not copy, the address is selected instead.
 */
export function PcAddress({ url }: { readonly url: string }) {
  const t = useT();
  const shown = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  const label = copied ? t("Copied") : t("Copy address");
  return (
    <p className="connect-pc-address flex items-center gap-2 min-w-0 m-0 text-sm" data-testid="connect-pc-address">
      <span className="connect-pc-address-label flex-none text-text-dim">{t("This PC's address")}</span>
      <code ref={shown} className="min-w-0 overflow-hidden text-text-strong font-mono text-ellipsis whitespace-nowrap">{url}</code>
      <button type="button" className="icon-button flex-none" aria-label={label} title={label} onClick={() => void copyText(url, shown.current).then(setCopied)}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </button>
    </p>
  );
}

/** What a phone scans, on the relay tab alone: the QR code that opens this PC in the Ovis app. Never drawn on a touch screen (TOUCH_QUERY), which cannot scan itself. */
export function PhoneScan({ children }: { children: ReactNode }) {
  const t = useT();
  return (
    <section className="connect-phone-scan flex flex-col gap-2 pt-3 border-t border-border" aria-label={t("Phone")} data-testid="connect-phone-scan">
      <p className="settings-label connect-phone-scan-title flex items-center gap-1 [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)] [&_svg]:flex-none"><Smartphone aria-hidden="true" />{t("Scan it with the Ovis app on your phone")}</p>
      {children}
    </section>
  );
}

export function RelayRoute({ relay, readOnly, phone = false, pairHere = false, sameName = null, compact = false, qrOnly = false, onInAccount, onOffer }: {
  relay: RelayState;
  qrOnly?: boolean;
  onInAccount?: () => void;
  /** told of each QR code's offer as it is drawn (RelayPairing `onOffer`) */
  onOffer?: (offer: RelayOffer) => void;
  compact?: boolean;
  readOnly: boolean;
  phone?: boolean;
  pairHere?: boolean;
  /** a relay device under this phone's name: a hint, never proof that this phone is paired */
  sameName?: string | null;
}) {
  const t = useT();
  const { status, pending, request } = relay;
  const [error, setError] = useState<string | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [opening, setOpening] = useState(false);
  const resetButton = useRef<HTMLButtonElement>(null);
  if (status === null) return null;
  const pairThisPhone = async () => {
    setError(null);
    setOpening(true);
    try { await openOwnOffer((await requestRelayOffer()).url); } catch (reason) { setError(failureText(reason)); } finally { setOpening(false); }
  };
  const notStarted = status.blocked === null && status.phase === "off" && status.error !== null;
  const start = async () => {
    setError(null);
    try { await request("start"); } catch (reason) { setError(failureText(reason)); }
  };
  return (
    <div className="connect-phone-relay flex flex-col gap-3 min-w-0 [&_p]:m-0">
      {!compact && <p className="relay-status" role="status">{statusText(t, status)}</p>}
      {readOnly && <p className="settings-condition" data-testid="relay-owner-help">{t("Only the PC's owner can control the relay, using a direct connection. Open Ovis on the PC or at its direct address.")}</p>}
      {notStarted && <p className="settings-hint relay-error" role="alert">{t("The relay did not start: {message}", { message: status.error })}</p>}
      {notStarted && !readOnly && (
        <div className="phone-actions flex gap-2">
          <button type="button" className="btn" disabled={pending} onClick={() => void start()}><RefreshCw aria-hidden="true" />{t("Try again")}</button>
        </div>
      )}
      {pairHere && !readOnly && status.blocked === null && status.phase === "off" && !notStarted && <p className="settings-description">{t("Turn it on with the switch above, then this phone can use it in one tap.")}</p>}
      {pairHere && status.phase === "online" && !readOnly && (
        <div className="connect-phone-self flex flex-col gap-2">
          <p className="settings-description">{t("Pairs this phone through the relay, so Ovis keeps working away from home.")}</p>
          {sameName !== null && <p className="settings-hint">{t("A device with this phone's name ({name}) is already paired through the relay.", { name: sameName })}</p>}
          <div className="phone-actions flex gap-2"><button type="button" className="btn btn-primary" disabled={opening} onClick={() => void pairThisPhone()}>{t("Use the relay on this phone")}</button></div>
        </div>
      )}
      {error !== null && <p className="settings-hint relay-error" role="alert">{error}</p>}
      {status.phase === "online" && !readOnly && <RelayPairing phone={phone} compact={compact} qrOnly={qrOnly} onInAccount={onInAccount} {...(onOffer ? { onOffer } : {})} />}
      {!compact && !readOnly && status.blocked !== "serve_only" && (
        <div className="phone-actions connect-phone-reset flex gap-2 pt-2 border-t border-border">
          <button ref={resetButton} type="button" className="btn btn-ghost" disabled={pending} onClick={() => setConfirmingReset(true)}>{t("Reset relay identity")}</button>
        </div>
      )}
      {confirmingReset && (
        <ConfirmDialog title={t("Reset the relay identity?")} body={t("Phones paired through the relay will need to scan a new code.")}
          confirmLabel={t("Reset")} onClose={() => setConfirmingReset(false)} onConfirm={async () => {
            await request("reset-identity");
            setConfirmingReset(false);
            window.requestAnimationFrame(() => resetButton.current?.focus());
          }} />
      )}
    </div>
  );
}

/**
 * what the code views of one dialog share (CodeRoute `shared`), one on screen at a time: the last code made or
 * announced, and whether a view of this dialog has asked for one (`wanted`: a press). Until then no view shows digits
 * another place of the page made (the setup guide's relay QR code, Settings' Devices group)
 */
export interface SharedCode { code: PairingCode | null; wanted: boolean }

/** the newest code request of any opening: the server keeps one pending code, so an older answer is a dead code */
let latestPairRequest = 0;

/** The code for another PC, which has no camera: it is pasted there, and that PC reaches this one from any network then. */
function CopyForPc({ code }: { code: string }) {
  const t = useT(), [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col items-start gap-2">
      <button type="button" className="btn" onClick={() => void copyText(code).then(setCopied)}><Copy aria-hidden="true" />{t("Copy it for another PC")}</button>
      {copied && <p className="settings-hint" role="status">{t("Copied. On the other PC, paste it under Add a connection → Address.")}</p>}
    </div>
  );
}

/**
 * `shared`: the code this dialog's view before this one showed. A view made on a press (never one that starts by itself)
 * takes it while it is good instead of asking for another, which would end it (the PC keeps one pending code) after it
 * was copied there.
 */
export function CodeRoute({ pairUrl, startAtOnce, shared, phone = false, compact = false }: { pairUrl: string | null; startAtOnce: boolean; shared?: MutableRefObject<SharedCode>; phone?: boolean; compact?: boolean }) {
  const t = useT();
  /** this view asked for a code: its press, or its opening with one (`startAtOnce`) */
  const wanted = useRef(false);
  const want = (): void => { wanted.current = true; if (shared) shared.current = { ...shared.current, wanted: true }; };
  // a view made on a press shows the code the dialog's view before it showed, while it is good
  const [code, setCode] = useState<PairingCode | null>(() => {
    const held = shared?.current.code;
    return !startAtOnce && shared?.current.wanted === true && held && Date.parse(held.expires_at) > Date.now() ? held : null;
  });
  const [left, setLeft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const requesting = useRef(false);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const announcing = useRef(false);

  useEffect(() => {
    const onCode = (event: Event) => {
      if (announcing.current) return;
      const detail = (event as CustomEvent<AnnouncedCode>).detail;
      // a QR code shown alone (the relay tab's) is never shown here as digits; the PC's one pending code is now that
      // one, so the code this showed is gone
      const next = detail.qrOnly === true ? null : detail;
      // the relay's QR code announces the code this shows again, without what the PC gave with it for another PC
      const known = (shown: PairingCode | null): PairingCode | null => next && shown?.code === next.code ? { ...shown, ...next } : next;
      // read before the shared code is written: digits this dialog never asked for stay off it, whoever made them
      const asked = wanted.current || shared?.current.wanted === true;
      if (shared) shared.current = { ...shared.current, code: known(shared.current.code) };
      setCode((shown) => asked ? known(shown) : null);
    };
    window.addEventListener(PAIRING_CODE_EVENT, onCode);
    return () => window.removeEventListener(PAIRING_CODE_EVENT, onCode);
  }, []);

  useEffect(() => {
    if (code === null) return;
    const tick = () => {
      const ms = Date.parse(code.expires_at) - Date.now();
      if (ms <= 0) { setCode(null); return; }
      setLeft(`${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [code]);

  const pair = async () => {
    if (requesting.current) return;
    want();
    requesting.current = true;
    setBusy(true);
    setError(null);
    const request = ++latestPairRequest;
    try {
      const fresh = await startPairing();
      // a dialog closed and opened again asked after this one: its answer is the code that pairs, not this one
      if (request !== latestPairRequest) return;
      if (shared) shared.current = { ...shared.current, code: fresh };
      setCode(fresh);
      announcing.current = true;
      try { announcePairingCode(fresh); } finally { announcing.current = false; }
    } catch (reason) {
      setError(failureText(reason));
    }
    finally {
      requesting.current = false;
      setBusy(false);
    }
  };

  const started = useRef(false);
  useEffect(() => {
    if (!startAtOnce || started.current) return;
    started.current = true;
    void pair();
  }, [startAtOnce]);

  const spaced = code ? `${code.code.slice(0, 3)} ${code.code.slice(3)}` : "";
  const qrValue = code && pairUrl ? `${pairUrl.replace(/\/$/, "")}/?pair=${code.code}` : null;
  const newCode = <button type="button" className="btn" disabled={busy} aria-busy={busy || undefined} onClick={() => void pair()}><RefreshCw aria-hidden="true" />{t("New code")}</button>;
  if (compact && code === null && !busy && !started.current) return (
    <div className="connect-phone-code flex flex-col gap-3 min-w-0 [&_p]:m-0">
      <div className="phone-actions flex gap-2"><button type="button" className="btn" onClick={() => { started.current = true; void pair(); }}>{t("Get a pairing code")}</button></div>
      {error !== null && <p className="settings-hint" role="alert">{error}</p>}
    </div>
  );
  if (compact) return (
    <div className="connect-phone-code flex flex-col gap-3 min-w-0 [&_p]:m-0" role="status">
      <CompactPair qr={qrValue} qrLabel={code === null ? t("Pairing code") : t("QR code that pairs a phone with code {code}", { code: code.code })}
        code={code?.code ?? null} shown={code === null ? null : spaced} codeLabel={t("Pairing code")} busy={busy}
        qrNote={busy || code !== null ? undefined : t("This code expired.")}
        onRefresh={() => void pair()} />
      {code?.for_pc !== undefined && <CopyForPc key={code.for_pc} code={code.for_pc} />}
      {error !== null && <p className="settings-hint" role="alert">{error}</p>}
    </div>
  );
  return (
    <div className="connect-phone-code flex flex-col gap-3 min-w-0 [&_p]:m-0">
      {code === null ? (
        <>
          <p className="settings-description">{t("For a phone that can already open this address: on the same Wi-Fi, or through a tunnel or proxy.")}</p>
          <div className="phone-actions flex gap-2"><button type="button" className="btn btn-primary" disabled={busy} aria-busy={busy || undefined} onClick={() => void pair()}>{t("Get a pairing code")}</button></div>
        </>
      ) : phone ? (
        <div className="devices-pairing devices-pairing-phone flex flex-col items-start gap-2 p-4 bg-elevated border border-border rounded-md [&_.settings-label]:block [&_.phone-actions]:mt-3" role="status">
          <p className="settings-label">{t("On the other device, enter this code")}</p>
          <p className="devices-code devices-code-large m-0 font-mono text-[length:calc(var(--fs-pairing)*1.25)] font-semibold tracking-[var(--tracking-code)] text-text-strong">{spaced}</p>
          <p className="settings-description">{t("Open the app's address on that device and enter it.")} {t("Expires in {time}.", { time: left })}</p>
          {qrValue !== null ? <ShareLink url={qrValue} copyLabel={t("Copy link")}>{newCode}</ShareLink> : <div className="phone-actions flex gap-2">{newCode}</div>}
          {qrValue !== null && <QrReveal value={qrValue} label={t("QR code that pairs a phone with code {code}", { code: code.code })} hint={t("Scan it with the other device's camera.")} />}
        </div>
      ) : (
        <div className="devices-pairing flex items-start gap-4 p-4 bg-elevated border border-border rounded-md max-[640px]:flex-col [&_.settings-label]:block [&_.phone-actions]:mt-3" role="status">
          {qrValue !== null && <QrCode value={qrValue} label={t("QR code that pairs a phone with code {code}", { code: code.code })} />}
          <div>
            <p className="settings-label">{t("On the other device, enter this code")}</p>
            <p className="devices-code mt-1 mb-2 mx-0 font-mono text-pairing font-semibold tracking-[var(--tracking-code)] text-text-strong">{spaced}</p>
            <p className="settings-description">
              {t(qrValue !== null ? "Or scan the QR code: it opens the app with the code filled in." : "Open the app's address on that device and enter it.")} {t("Expires in {time}.", { time: left })}
            </p>
            {qrValue !== null && (
              <p className="devices-link flex flex-wrap items-center gap-x-2 gap-y-1 mt-2 mb-0 mx-0 font-mono text-xs [overflow-wrap:anywhere] [&_a]:text-accent">
                <span className="settings-description">{t("Or send this link to it:")}</span>
                <a ref={linkRef} href={qrValue}>{qrValue}</a>
                <button type="button" className="btn btn-ghost" onClick={() => void copyText(qrValue, linkRef.current).then((ok) => { if (ok) { setCopied(true); window.setTimeout(() => setCopied(false), 1600); } })}>{t(copied ? "Copied" : "Copy")}</button>
              </p>
            )}
            <div className="phone-actions flex gap-2">{newCode}</div>
          </div>
        </div>
      )}
      {error !== null && <p className="settings-hint" role="alert">{error}</p>}
    </div>
  );
}
