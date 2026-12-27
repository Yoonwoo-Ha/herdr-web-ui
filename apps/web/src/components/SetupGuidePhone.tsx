/** The setup guide's phone step: pairing a phone by QR code, through the relay, Wi-Fi or Tailscale, and the app store badges. */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Check, Copy, ExternalLink as ExternalLinkIcon, Globe, Info, LoaderCircle, Network, RefreshCw, RotateCw, Smartphone, Wifi } from "lucide-react";
import type { HealthAuth, PairingCode, RemoteAccess } from "../../../../packages/protocol/protocol.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import { fetchDevices, fetchRemoteAccess, startPairing } from "../lib/api.ts";
import { STORE_PAGES } from "../../../../next/bridge/lib/appShell.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { pairThisBrowser, UnconfirmedPairing } from "../lib/pairing.ts";
import { isLoopbackHost, phonePlan, thisDeviceKind } from "../../../../next/bridge/lib/phone.ts";
import { useSettings } from "../lib/settings.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { isPhoneDevice, pairedSince, phoneBoxMode, phoneBoxStays, phoneWay, relayOnlyPc, relayStep, type PhoneBoxOpening } from "../lib/setupGuideFlow.ts";
import { failureText, inRelayShell, useRelay, type RelayState } from "../lib/useRelay.ts";
import { userErrorMessage, userFailure } from "../lib/userError.ts";
import { QrCode } from "./QrCode.tsx";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { ExternalLink } from "../../../../next/bridge/lib/externalLink.ts";
import { RelayPairing, statusText } from "./RelayPanel.tsx";
import { RelayOnlyWarning } from "./RelayOnlyWarning.tsx";
import { cn } from "./ui/cn.ts";
import { UiTabs, UiTabsList, UiTabsPanel, UiTabsTab } from "./ui/Tabs.tsx";

const MUTED_CLS = "setup-muted m-0 text-text-dim text-sm";
const ERROR_CLS = "setup-error m-0 py-[var(--space-2)] px-[var(--space-3)] rounded-md bg-danger-tint text-danger-text text-sm";
const TEXT_CLS = "setup-text m-0 text-text text-md leading-[var(--lh-base)]";
const PAIRED_CLS = "setup-paired inline-flex items-center gap-[var(--space-1)] text-status-done [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]";
const RELAY_STATE_CLS = "setup-phone-relay-state inline-flex items-center gap-[var(--space-2)] [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]";
const QR_ADDRESS_CLS = "setup-qr-address flex items-center gap-[var(--space-1)] min-w-0 [&_code]:[overflow-wrap:anywhere] [&_code]:text-text-strong [&_code]:font-mono [&_code]:text-sm";
const PATH_HEAD_CLS = "setup-path-head flex items-center gap-[var(--space-2)] text-text-strong text-md font-semibold";
const PATH_NUM_CLS = "setup-path-num inline-grid flex-none place-items-center w-5 h-5 rounded-pill bg-accent-tint text-accent text-meta";

const PAIRING_POLL_MS = 3000;

/** the guide is open on a phone: a code on its screen is for another device's camera */
export const onPhone = (): boolean => thisDeviceKind() === "phone";

let pairedHere = false;

// the guide's code request, while it is out: a box closed and opened again joins it instead of
// sending a second one (each new code replaces the server's pending one)
let pairingOut: Promise<PairingCode> | null = null;

const guidePairingCode = (): Promise<PairingCode> => pairingOut ??= startPairing().finally(() => { pairingOut = null; });

// the relay's start, while it is out, kept here too: Back or Continue mounts the phone step afresh, and its tabs
// must still wait for a start a box since gone sent
let relayStartOut = false;

const relayStartWatchers = new Set<() => void>();

const watchRelayStart = (watch: () => void): (() => void) => { relayStartWatchers.add(watch); return () => { relayStartWatchers.delete(watch); }; };

const relayStarting = (): boolean => relayStartOut;

const setRelayStartOut = (out: boolean): void => { relayStartOut = out; for (const watch of relayStartWatchers) watch(); };

const useRelayStarting = (): boolean => useSyncExternalStore(watchRelayStart, relayStarting);

interface PhoneBoxProps {
  opening: PhoneBoxOpening;
  onWithdraw: () => void;
  auth: HealthAuth | null;
  security: SecurityFacts;
  onOpenSettings: () => void;
  onPaired: () => void;
  onPhonePaired: (name: string) => void;
  opensAll: boolean;
}

export function PhoneBox({ opening, onWithdraw, auth, security, onOpenSettings, onPaired, onPhonePaired, opensAll }: PhoneBoxProps) {
  const t = useT();
  const relay = useRelay();
  const [other, setOther] = useState(false);
  const way = other ? "other" : phoneWay(relay, inRelayShell(), auth);
  const starting = useRelayStarting();
  const led = useRef(false);
  if (way === "relay") led.current = true;
  const stays = phoneBoxStays(other ? "tap" : opening, way, led.current);
  useEffect(() => { if (!stays) onWithdraw(); }, [stays]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!stays) return null;
  if (way === "wait") return (
    <div className="setup-phone-relay flex flex-col items-start gap-[var(--space-3)] p-[var(--space-4)] border border-border rounded-md bg-panel [&>.setup-actions]:self-stretch [&>.setup-error]:self-stretch">
      <p className={MUTED_CLS}><LoaderCircle aria-hidden="true" className="setup-spin" /></p>
      <button type="button" className="setup-link setup-phone-other" disabled={starting} onClick={() => setOther(true)}>{t("Use Tailscale or Wi-Fi instead")}</button>
    </div>
  );
  if (way === "other") return <PhoneQr auth={auth} onOpenSettings={onOpenSettings} onPaired={onPaired} onPhonePaired={onPhonePaired} />;
  // as Settings → Phone works it out: the relay closes a gate still open with no token set (apps/host/relay/service.ts)
  const closesGate = security.state === "known" && security.summary.pairing_gate === "open" && !security.summary.token_configured;
  return <RelayBox relay={relay} auth={auth} closesGate={closesGate} opensAll={opensAll} relayOnly={security.state === "known" && relayOnlyPc(security.summary)} onPaired={onPaired} onPhonePaired={onPhonePaired} onOther={() => setOther(true)} />;
}

/**
 * The user's tap on the relay's button is the consent. Turning it on closes a device
 * gate still open, which would shut out a browser in only because nothing is paired yet (auth via
 * "open": a LAN or tailnet address, never the PC's loopback), so that browser pairs itself first.
 */
function RelayBox({ relay, auth, closesGate, opensAll, relayOnly, onPaired, onPhonePaired, onOther, tight = false }: { relay: RelayState; auth: HealthAuth | null; closesGate: boolean; opensAll: boolean; relayOnly: boolean; onPaired: () => void; onPhonePaired: (name: string) => void; onOther?: () => void; tight?: boolean }) {
  const t = useT();
  const { status, pending, request, reread } = relay;
  const [error, setError] = useState<string | null>(null);
  const [pairedSelf, setPairedSelf] = useState(false);
  const startOut = useRelayStarting();
  // a start this box did not send (a box since gone did) answered only that box: read the relay again
  const startWasOut = useRef(startOut);
  useEffect(() => {
    if (startWasOut.current && !startOut) reread();
    startWasOut.current = startOut;
  }, [startOut, reread]);
  if (status === null) return null;
  const step = relayStep(status);
  const busy = pending || startOut;
  const start = async (): Promise<void> => {
    if (busy) return;
    setRelayStartOut(true);
    setError(null);
    try {
      if (auth?.via === "open" && !pairedHere) {
        // not bounded here: a second pairing beside one still out could leave its void cookie in place of the good one
        // (pairing.ts), so the ways wait for it as they wait for the start; Set up later, Back and Escape still work
        await pairThisBrowser();
        pairedHere = true;
        setPairedSelf(true);
        onPaired();
      }
      // bounded by requestRelay itself: the ways wait as long as the start is out
      await request("start");
    } catch (reason: unknown) {
      setError(reason instanceof UnconfirmedPairing ? t("Couldn't connect this browser. Turn on cookies.") : failureText(reason));
    } finally { setRelayStartOut(false); }
  };
  return (
    <div className={cn("setup-phone-relay flex flex-col items-start [&>.setup-actions]:self-stretch [&>.setup-error]:self-stretch", tight ? "gap-[var(--space-2)] p-0 border-0 bg-transparent" : "gap-[var(--space-3)] p-[var(--space-4)] border border-border rounded-md bg-panel")}>
      {step === "off" && (
        <>
          {!tight && <p className="setup-phone-relay-lead m-0 text-text text-md leading-[var(--lh-base)]">{t("Reach this PC from anywhere.")}</p>}
          {closesGate && <p className={MUTED_CLS}>{t("New browsers will then need a code.")}</p>}
          <div className="setup-actions">
            <button type="button" className="btn" disabled={busy} onClick={() => void start()}><Smartphone aria-hidden="true" />{t("Turn on")}</button>
          </div>
        </>
      )}
      {step === "starting" && <p className={`${MUTED_CLS} ${RELAY_STATE_CLS}`} role="status">{status.phase === "connecting" && <LoaderCircle aria-hidden="true" className="setup-spin" />}{statusText(t, status)}</p>}
      {step === "not-started" && (
        <>
          <p className={ERROR_CLS} role="alert">{t("Couldn't turn it on: {message}", { message: status.error ?? "" })}</p>
          <div className="setup-actions">
            <button type="button" className="btn" disabled={busy} onClick={() => void start()}><RotateCw aria-hidden="true" />{t("Try again")}</button>
          </div>
        </>
      )}
      {step === "online" && (tight && !onPhone() ? <TightRelayQr onPhonePaired={onPhonePaired} /> : <RelayQr onPhonePaired={onPhonePaired} />)}
      <RelayOnlyWarning opensAll={opensAll} relayOnly={relayOnly} />
      {pairedSelf && <span className={PAIRED_CLS} role="status"><Check aria-hidden="true" />{t("This browser is connected first.")}</span>}
      {/* a failed start's reason shows once, in its own line, when the relay says it did not start; any other failure (a retry's own pairing) shows here */}
      {error !== null && (step !== "not-started" || error !== status.error) && <p className={ERROR_CLS} role="alert">{error}</p>}
      {/* not while the relay starts: its start closes the gate, which would spend the other way's pairing code */}
      {onOther !== undefined && <button type="button" className="setup-link setup-phone-other" disabled={busy} onClick={onOther}>{t("Use Tailscale or Wi-Fi instead")}</button>}
    </div>
  );
}

/** The relay's pairing code is single-use, so once a new device is listed the QR gives way to Paired and New code. */
function RelayQr({ onPhonePaired }: { onPhonePaired: (name: string) => void }) {
  const t = useT();
  const [paired, setPaired] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (paired !== null) return;
    let live = true;
    let asked = false;
    let known: ReadonlySet<string> | null = null;
    const look = (): void => {
      if (asked) return;
      asked = true;
      void fetchDevices().then((devices) => {
        if (!live) return;
        if (known === null) { known = new Set(devices.map((device) => device.id)); return; }
        const fresh = pairedSince(devices, known);
        if (fresh !== undefined) { setPaired(fresh.label); if (isPhoneDevice(fresh)) onPhonePaired(fresh.label); }
      }, () => { /* asked again on the next turn */ }).finally(() => { asked = false; });
    };
    look();
    const poll = window.setInterval(look, PAIRING_POLL_MS);
    return () => { live = false; window.clearInterval(poll); };
  }, [paired]); // eslint-disable-line react-hooks/exhaustive-deps
  if (paired !== null) return (
    <p className={`${RELAY_STATE_CLS} m-0`}>
      <span className={PAIRED_CLS} role="status"><Check aria-hidden="true" />{t("Paired: {name}.", { name: paired })}</span>{" "}
      <button type="button" className="setup-link" onClick={() => { setPaired(null); setRound((count) => count + 1); }}>{t("New code")}</button>
    </p>
  );
  return <RelayPairing key={round} phone={onPhone()} />;
}

/**
 * A browser in only because nothing is paired yet pairs itself first, as Settings → Phone's Pair this
 * device now does, so the phone paired next does not shut it out.
 */
function PhoneQr({ auth, onOpenSettings, onPaired, onPhonePaired, given, large = false, shown = true }: { auth: HealthAuth | null; onOpenSettings: () => void; onPaired: () => void; onPhonePaired: (name: string) => void; given?: string; large?: boolean; shown?: boolean }) {
  const t = useT();
  const [access, setAccess] = useState<RemoteAccess | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    fetchRemoteAccess().then((answer) => { if (live) setAccess(answer); }, () => { if (live) setAccess(null); });
    return () => { live = false; };
  }, []);
  const plan = phonePlan({ protocol: window.location.protocol, hostname: window.location.hostname, origin: window.location.origin, secure: window.isSecureContext, shell: inRelayShell() }, access ?? null);
  const address = given ?? (access === undefined ? undefined : plan.kind === "here" || plan.kind === "served" ? plan.url : isLoopbackHost(window.location.hostname) ? null : window.location.origin);
  const mode = phoneBoxMode(address, pairedHere && auth?.via === "open" ? { ...auth, via: "device" } : auth);
  useEffect(() => { if (mode === "settings") onOpenSettings(); }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps
  // a pairing code for the QR, asked for by the user each time (opening the box, New code): never
  // renewed behind their back, where it would replace a code Settings → Phone shows. Used by a phone
  // (a device paired since) or run out, it is gone.
  const [code, setCode] = useState<PairingCode | null>(null);
  const [paired, setPaired] = useState<string | null>(null);
  const [asking, setAsking] = useState(0);
  // a code request out: New code waits for it (a second one could replace the code the first shows)
  const [requesting, setRequesting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  // hidden behind another way's tab: the PC keeps one pairing code at a time, and that way (or Settings) may replace
  // this one, so its code goes, and its device check with it; back in view, New code asks for one on a press
  // a phone that paired while it was hidden is said once it is shown again (one read of the devices)
  const dropped = useRef(false);
  const shownNow = useRef(shown);
  shownNow.current = shown;
  useEffect(() => {
    if (!shown) { if (code !== null) dropped.current = true; setCode(null); return; }
    if (!dropped.current) return;
    dropped.current = false;
    let live = true;
    fetchDevices().then((devices) => {
      const fresh = pairedSince(devices, before.current);
      if (live && fresh !== undefined) { setPaired(fresh.label); if (isPhoneDevice(fresh)) onPhonePaired(fresh.label); }
    }, () => { /* unknown: New code stays offered */ });
    return () => { live = false; };
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = mode === "qr" || (mode === "pair-self" && (!large || pairedHere || agreed));
  const before = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    setRequesting(true);
    setFailure(null);
    // read before the code and right after it: a device that paired in between used an older code
    // (one Settings showed); one missed this way only goes unconfirmed, never claimed wrongly
    void (async () => {
      if (mode === "pair-self" && !pairedHere) {
        await pairThisBrowser();
        pairedHere = true;
        onPaired();
      }
      const first = await fetchDevices();
      if (!live) return;
      const fresh = await guidePairingCode();
      const after = await fetchDevices();
      // hidden meanwhile: another way may take a newer code, so this answer is not shown later (#3970)
      if (!live || !shownNow.current) return;
      before.current = new Set([...first, ...after].map((device) => device.id));
      setCode(fresh);
    })().catch((error: unknown) => { if (live) { setCode(null); setFailure(error instanceof UnconfirmedPairing ? t("Couldn't connect this browser. Turn on cookies.") : userFailure(error).kind === "unknown" ? t("Couldn't make a code. Try again.") : userErrorMessage(error).message); } }).finally(() => { if (live) setRequesting(false); });
    return () => { live = false; };
  }, [ready, asking]);
  useEffect(() => {
    if (code === null) return;
    let live = true;
    let asked = false;
    const expiry = window.setTimeout(() => { if (live) setCode(null); }, Math.max(0, Date.parse(code.expires_at) - Date.now()));
    const look = (): void => {
      if (asked) return;
      asked = true;
      void fetchDevices().then((devices) => {
        if (!live) return;
        const fresh = pairedSince(devices, before.current);
        if (fresh !== undefined) { setPaired(fresh.label); setCode(null); if (isPhoneDevice(fresh)) onPhonePaired(fresh.label); }
      }, () => { /* asked again on the next turn */ }).finally(() => { asked = false; });
    };
    look();
    const poll = window.setInterval(look, PAIRING_POLL_MS);
    return () => { live = false; window.clearTimeout(expiry); window.clearInterval(poll); };
  }, [code]); // eslint-disable-line react-hooks/exhaustive-deps
  if (large && mode === "pair-self" && !pairedHere && !agreed) return (
    <div className="setup-method-step flex flex-col gap-[var(--space-2)]">
      <p className={TEXT_CLS}>{t("New browsers will then need a code.")}</p>
      <div><button type="button" className="btn" onClick={() => setAgreed(true)}>{t("Show QR code")}</button></div>
    </div>
  );
  if (!ready || typeof address !== "string") return <p className={MUTED_CLS}><LoaderCircle aria-hidden="true" className="setup-spin" /></p>;
  const value = code === null ? address : `${address.replace(/\/$/, "")}/?pair=${code.code}`;
  if (large) return (
    <QrPanel value={value} label={code === null ? t("Open this address on your phone") : t("QR code that pairs a phone with code {code}", { code: code.code })} address={address}>
      {paired !== null && <span className={PAIRED_CLS} role="status"><Check aria-hidden="true" />{t("Paired: {name}.", { name: paired })}</span>}
      {pairedHere && <span className={PAIRED_CLS} role="status"><Check aria-hidden="true" />{t("This browser is connected first.")}</span>}
      {failure !== null && <span className={ERROR_CLS} role="alert">{failure}</span>}
      {code === null && <button type="button" className="btn" aria-disabled={requesting || undefined} onClick={() => { if (requesting) return; setPaired(null); setAsking((count) => count + 1); }}><RefreshCw aria-hidden="true" />{failure !== null ? t("Try again") : t("New code")}</button>}
    </QrPanel>
  );
  return (
    <div className="setup-phone-qr flex flex-wrap items-center gap-[var(--space-4)] p-[var(--space-4)] border border-border rounded-md bg-panel">
      <QrCode value={value} label={code === null ? t("Open this address on your phone") : t("QR code that pairs a phone with code {code}", { code: code.code })} size={136} />
      <div className="setup-phone-qr-text flex flex-1 flex-col gap-[var(--space-1)] min-w-0 text-text-dim text-sm [&_code]:[overflow-wrap:anywhere] [&_code]:text-text-strong [&_code]:font-mono [&_strong]:text-text-strong [&_strong]:font-mono [&_strong]:tracking-[var(--tracking-code)]">
        {paired !== null && <span className={PAIRED_CLS} role="status"><Check aria-hidden="true" />{t("Paired: {name}.", { name: paired })}</span>}
        {pairedHere && <span className={PAIRED_CLS} role="status"><Check aria-hidden="true" />{t("This browser is connected first.")}</span>}
        {failure !== null && <span className={ERROR_CLS} role="alert">{failure}</span>}
        <span>{t("Open this address on your phone")}</span>
        <code>{address}</code>
        {code !== null ? <span>{t("Pairing code")} <strong>{code.code}</strong></span>
          : <button type="button" className="setup-link" aria-disabled={requesting || undefined} onClick={() => { if (requesting) return; setPaired(null); setAsking((count) => count + 1); }}>{t("New code")}</button>}
      </div>
    </div>
  );
}

const STORES = {
  "app-store": { url: STORE_PAGES.ios, badge: `${import.meta.env.BASE_URL}store-badges/app-store-en.svg`, width: 120, height: 40 },
  "google-play": { url: STORE_PAGES.android, badge: "google-play", width: 135, height: 52 },
} as const;

type Store = keyof typeof STORES;

type PhoneMethod = "relay" | "wifi" | "tailscale";

function badgeSrc(store: Store, language: string): string {
  if (store === "app-store") return STORES["app-store"].badge;
  const lang = language.startsWith("ko") ? "ko" : language.startsWith("ja") ? "ja" : language.startsWith("zh") ? "zh-cn" : "en";
  return `${import.meta.env.BASE_URL}store-badges/google-play-${lang}.png`;
}

/**
 * Deliberately narrow: an IPv6 link-local address needs a zone a phone's browser cannot type, and a bare machine
 * name may not resolve on a phone; those pages keep the line that sends the user to another way.
 */
function wifiAddress(): string | null {
  const host = window.location.hostname;
  const lan = /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.endsWith(".local");
  return lan ? window.location.origin : null;
}

function QrPanel({ value, label, address, scanLine, children }: { value: string; label: string; address: string; scanLine?: string; children?: ReactNode }) {
  const t = useT();
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <div className="setup-qr-panel flex items-start gap-[var(--space-4)] max-[640px]:flex-wrap [&>.qr]:flex-none">
      <QrCode value={value} label={label} size={168} />
      <div className="setup-qr-panel-text flex flex-[1_1_12em] flex-col gap-[var(--space-2)] min-w-0 text-text-dim text-sm [&_strong]:text-text-strong [&_strong]:font-mono [&_strong]:tracking-[var(--tracking-code)]">
        <p className="setup-qr-scan m-0 text-text text-md">{scanLine ?? t(onPhone() ? "Scan it with the camera of the other device." : "Scan with your phone's camera.")}</p>
        <div className={QR_ADDRESS_CLS}>
          <code>{address}</code>
          <button type="button" className="icon-button" aria-label={t("Copy address")} title={t("Copy address")} onClick={() => void copyText(address).then(setCopied)}><Copy aria-hidden="true" /></button>
        </div>
        {children}
        <span className={MUTED_CLS} role="status">{copied === true ? t("Copied") : null}</span>
      </div>
    </div>
  );
}

function TightRelayQr({ onPhonePaired }: { onPhonePaired: (name: string) => void }) {
  const t = useT();
  const [more, setMore] = useState(false);
  return (
    <div className={more ? "setup-relay-tight is-more" : "setup-relay-tight"}>
      <RelayQr onPhonePaired={onPhonePaired} />
      <button type="button" className="setup-link setup-relay-more mt-[var(--space-2)]" aria-expanded={more} onClick={() => setMore(!more)}>{more ? t("Back to QR") : t("Other ways")}</button>
    </div>
  );
}

function StoreQr({ store }: { store: Store }) {
  const t = useT();
  const { url } = STORES[store];
  const name = store === "app-store" ? "App Store" : "Google Play";
  return (
    <QrPanel value={url} label={t("QR code that opens {store}", { store: name })} address={url} scanLine={t("Scan to open {store}.", { store: name })}>
      <ExternalLink kind="link" className="setup-link" href={url}>{t("Open {store}", { store: name })} <ExternalLinkIcon aria-hidden="true" /></ExternalLink>
    </QrPanel>
  );
}

function StoreBadges({ shown, onShow }: { shown: Store | null; onShow: (store: Store) => void }) {
  const t = useT();
  const { settings } = useSettings();
  const language = settings.language === "system" ? navigator.language : settings.language;
  const look = "setup-store inline-flex p-[2px] border border-transparent rounded-md bg-transparent cursor-pointer";
  return (
    <div className="setup-stores flex items-center gap-[var(--space-2)]">
      {(["app-store", "google-play"] as const).map((store) => {
        // Google's badge artwork carries its own clear space: drawn taller, its badge matches the App Store's
        const badge = <img className={store === "google-play" ? "block w-auto h-[46px] -my-[7px]" : "block w-auto h-8"} src={badgeSrc(store, language)} alt={store === "app-store" ? t("Download on the App Store") : t("Get it on Google Play")} width={STORES[store].width} height={STORES[store].height} />;
        // the phone that gets the app opens its store: a code on its own screen is nothing it can scan
        return onPhone()
          ? <ExternalLink key={store} kind="link" className={look} href={STORES[store].url}>{badge}</ExternalLink>
          : <button key={store} type="button" className={cn(look, "aria-pressed:border-accent aria-pressed:shadow-[0_0_0_var(--hairline)_var(--accent)]")} aria-pressed={shown === store} onClick={() => onShow(store)}>{badge}</button>;
      })}
    </div>
  );
}

interface MethodProps {
  auth: HealthAuth | null;
  security: SecurityFacts;
  onOpenSettings: () => void;
  onPaired: () => void;
  onPhonePaired: (name: string) => void;
  opensAll: boolean;
}

function MethodPanel({ method, shown = true, ...props }: MethodProps & { method: PhoneMethod; shown?: boolean }) {
  const t = useT();
  const relay = useRelay();
  // each return into view after another way was shown: the PC keeps one pairing code, which that way may have
  // replaced, so the relay's box is drawn afresh and asks for an offer carrying the PC's current code
  const [returns, setReturns] = useState(0);
  const wasShown = useRef(shown);
  useEffect(() => {
    if (shown && !wasShown.current) setReturns((count) => count + 1);
    wasShown.current = shown;
  }, [shown]);
  if (method === "relay") {
    if (phoneWay(relay, inRelayShell(), props.auth) === "other") return <p className="setup-note"><Info aria-hidden="true" />{t("Not available on this PC.")}</p>;
    if (relay.status === null) return <p className={MUTED_CLS}><LoaderCircle aria-hidden="true" className="setup-spin" /></p>;
    const closesGate = props.security.state === "known" && props.security.summary.pairing_gate === "open" && !props.security.summary.token_configured;
    return <RelayBox key={returns} tight relay={relay} auth={props.auth} closesGate={closesGate} opensAll={props.opensAll} relayOnly={props.security.state === "known" && relayOnlyPc(props.security.summary)} onPaired={props.onPaired} onPhonePaired={props.onPhonePaired} />;
  }
  if (method === "wifi") {
    const address = wifiAddress();
    if (address === null) return <p className="setup-note"><Info aria-hidden="true" />{t("No Wi-Fi address to show here. Use Anywhere instead.")}</p>;
    return <PhoneQr given={address} large shown={shown} auth={props.auth} onOpenSettings={props.onOpenSettings} onPaired={props.onPaired} onPhonePaired={props.onPhonePaired} />;
  }
  return <TailscaleMethod shown={shown} {...props} />;
}

function TailscaleMethod(props: MethodProps & { shown?: boolean }) {
  const t = useT();
  const [access, setAccess] = useState<RemoteAccess | null | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    fetchRemoteAccess().then((answer) => { if (live) setAccess(answer); }, () => { if (live) setAccess(null); });
    return () => { live = false; };
  }, []);
  if (access === undefined) return <p className={MUTED_CLS}><LoaderCircle aria-hidden="true" className="setup-spin" /></p>;
  // Tailscale's own address, never the page's: `shell: true` skips phonePlan's "this page itself" answer (an HTTPS page,
  // the relay app), which Settings → Phone gives and this tab must not
  const plan = phonePlan({ protocol: window.location.protocol, hostname: window.location.hostname, origin: window.location.origin, secure: window.isSecureContext, shell: true }, access);
  if (plan.kind === "here" || plan.kind === "served") return <PhoneQr given={plan.url} large shown={props.shown ?? true} auth={props.auth} onOpenSettings={props.onOpenSettings} onPaired={props.onPaired} onPhonePaired={props.onPhonePaired} />;
  if (plan.kind === "command") return (
    <div className="setup-method-step flex flex-col gap-[var(--space-2)]">
      <p className={TEXT_CLS}>{t("Run this once on this PC.")}</p>
      <div className={QR_ADDRESS_CLS}>
        <code>{plan.command}</code>
        <button type="button" className="icon-button" aria-label={t("Copy")} title={t("Copy")} onClick={() => void copyText(plan.command).then(setCopied)}><Copy aria-hidden="true" /></button>
      </div>
      <span className={MUTED_CLS} role="status">{copied ? t("Copied") : null}</span>
    </div>
  );
  return <p className="setup-note"><Info aria-hidden="true" />{plan.kind === "stopped" ? t("Tailscale isn't running.") : plan.kind === "missing" ? t("Tailscale isn't installed.") : t("Couldn't check for Tailscale.")}</p>;
}

function methodFacts(t: Translate): { id: PhoneMethod; icon: ReactNode; name: string; when: string; recommended?: true }[] {
  return [
    { id: "relay", icon: <Globe aria-hidden="true" />, name: t("Anywhere"), when: t("Works away from home too."), recommended: true },
    { id: "wifi", icon: <Wifi aria-hidden="true" />, name: t("Same Wi-Fi"), when: t("At home or at work.") },
    { id: "tailscale", icon: <Network aria-hidden="true" />, name: "Tailscale", when: t("If you use Tailscale.") },
  ];
}

function useShownInView(area: React.RefObject<HTMLElement | null>, shown: unknown): void {
  const narrow = useMediaQuery("(max-width: 640px)");
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const panel = area.current;
    if (shown === null || !narrow || panel === null) return;
    const step = panel.closest("li") ?? panel;
    const align = (): void => step.scrollIntoView({ block: "start" });
    align();
    const grows = new ResizeObserver(align);
    grows.observe(panel);
    const sheet = panel.closest(".setup-body");
    const stop = (): void => grows.disconnect();
    for (const kind of ["touchstart", "wheel", "pointerdown", "keydown"] as const) sheet?.addEventListener(kind, stop, { once: true, passive: true });
    return () => { grows.disconnect(); for (const kind of ["touchstart", "wheel", "pointerdown", "keydown"] as const) sheet?.removeEventListener(kind, stop); };
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function PhonePanel(props: MethodProps) {
  const t = useT();
  const [method, setMethod] = useState<PhoneMethod>("relay");
  const [store, setStore] = useState<Store | null>(null);
  const facts = methodFacts(t);
  const area = useRef<HTMLDivElement>(null);
  useShownInView(area, store ?? method);
  const [opened, setOpened] = useState<readonly PhoneMethod[]>([method]);
  useEffect(() => { setOpened((list) => list.includes(method) ? list : [...list, method]); }, [method]);
  // while the relay starts, no other way is picked (#3962 CodeRabbit): its start could close the gate and spend that way's code
  const relayBusy = useRelayStarting();
  const pick = (next: PhoneMethod): void => { if (relayBusy && next !== method) return; setStore(null); setMethod(next); };
  return (
    <UiTabs
      value={store === null ? method : null}
      onValueChange={(next) => { if (typeof next === "string") pick(next as PhoneMethod); }}
    >
      <ol className="setup-path flex flex-col gap-[var(--space-5)] m-0 p-0 list-none">
        <li className="setup-path-row flex flex-row flex-wrap items-center justify-between gap-[var(--space-2)]">
          <span className={PATH_HEAD_CLS}><span className={PATH_NUM_CLS} aria-hidden="true">1</span>{t("Get the app")}<span className={`${MUTED_CLS} setup-path-optional font-normal`}>{t("Optional")}</span></span>
          <StoreBadges shown={store} onShow={setStore} />
        </li>
        <li className="flex flex-col gap-[var(--space-2)]">
          <span className={PATH_HEAD_CLS} id="setup-path-ways"><span className={PATH_NUM_CLS} aria-hidden="true">2</span>{t("Pick how to connect")}</span>
          <UiTabsList aria-labelledby="setup-path-ways" className="setup-path-tabs gap-[var(--space-1)] border-b border-border-hairline max-[640px]:grid max-[640px]:grid-cols-3">
            {facts.map((fact) => (
              <UiTabsTab
                key={fact.id}
                value={fact.id}
                id={`setup-path-tab-${fact.id}`}
                aria-disabled={relayBusy && fact.id !== method ? true : undefined}
                className="setup-path-tab -mb-px border-b-2 border-b-transparent aria-selected:border-b-accent aria-disabled:cursor-not-allowed aria-disabled:opacity-50 [&_svg]:w-4 [&_svg]:h-4 max-[640px]:flex-col max-[640px]:justify-start max-[640px]:h-auto max-[640px]:px-[var(--space-1)] max-[640px]:py-[var(--space-1)] max-[640px]:text-center"
                onKeyDown={(event) => { if (relayBusy && (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End")) event.preventDefault(); }}
                onClick={() => { if (!relayBusy && store !== null) setStore(null); }}
              >
                {fact.icon}<span>{fact.name}</span>{fact.recommended && <span className="setup-badge py-0 px-[var(--space-1)] rounded-sm bg-accent-tint text-accent text-meta font-medium">{t("Recommended")}</span>}
              </UiTabsTab>
            ))}
          </UiTabsList>
          {store === null && <p className={`${MUTED_CLS} setup-path-hint`}>{facts.find((fact) => fact.id === method)!.when}</p>}
        </li>
        <li className="flex flex-col gap-[var(--space-2)]">
          <span className={PATH_HEAD_CLS}><span className={PATH_NUM_CLS} aria-hidden="true">3</span>{t(onPhone() ? "On the other device" : "Scan with your phone")}</span>
          <div id="setup-path-panel" className="setup-method-area pt-[var(--space-1)] [&>.setup-muted]:m-0 [&>.setup-note]:m-0" ref={area}>
            {store !== null && <StoreQr store={store} />}
            {/* a way once opened stays mounted while hidden: going back to it asks for no new code (one only on New code) */}
            {facts.map((fact) => (
              <UiTabsPanel key={fact.id} value={fact.id} keepMounted>
                {opened.includes(fact.id) && <MethodPanel method={fact.id} shown={method === fact.id} {...props} />}
              </UiTabsPanel>
            ))}
          </div>
        </li>
      </ol>
    </UiTabs>
  );
}
