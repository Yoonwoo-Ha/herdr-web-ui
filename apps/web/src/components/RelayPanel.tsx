import { useEffect, useRef, useState } from "react";
import { RefreshCw, ShieldAlert } from "lucide-react";

import "./RelayPanel.css";

import { ApiError, type RelayOffer } from "@ovis/sdk/host";
import { endPairing, requestRelayOffer, startPairing } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { callNative, hasNativePlugin } from "../../../../next/bridge/lib/nativeApp.ts";
import { failureText, announcePairingCode, PAIRING_CODE_EVENT, QR_CODE_ENDED_CHANNEL, tellOtherWindowsQrCodeEnded, type AnnouncedCode, type RelayState } from "../lib/useRelay.ts";
import type { DirectFirewall, RelayStatus } from "../../../../packages/protocol/protocol.ts";
import { RELAY_IDENTITY_SHARED } from "../../../../packages/protocol/relay-pass.ts";
import { decodeOffer } from "../../../../packages/mux/relay-offer.ts";
import { QrReveal, ShareLink } from "./PhonePanel.tsx";
import { KeyId } from "./KeyId.tsx";
import { QrCode } from "./QrCode.tsx";
import { CommandToCopy } from "./CommandToCopy.tsx";
import { SettingsRow, Toggle } from "./SettingsControls.tsx";

export function statusText(t: ReturnType<typeof useT>, status: RelayStatus): string {
  if (status.blocked === "serve_only") return t("Blocked: OVIS_TAILSCALE_SERVE_ONLY says tailscale serve is the only way in. Unset it on this PC and restart the app.");
  if (status.blocked === "identity_unreadable") return t("Blocked: this PC's relay identity cannot be read. Reset it under More settings in PCs & devices to use the relay again.");
  if (status.phase === "error" && status.error === RELAY_IDENTITY_SHARED) return t("Another Ovis uses this PC's relay identity, so the two keep disconnecting each other. On the copy, reset it under More settings in PCs & devices.");
  const pass = status.pass;
  if (pass?.refused && status.phase === "error" && pass.state !== "ok") return pass.state === "not_listed"
    ? t("Add this PC to your Ovis account to use the Ovis relay, or connect over the same Wi-Fi or Tailscale.")
    : pass.state === "limit"
    ? t("This account has as many PCs on the Ovis relay as it may. Remove one from your account to add this one.")
    : pass.state === "unavailable"
      ? t("Cannot reach the Ovis account service for a relay pass. Retrying.")
      : t("The Ovis relay needs an Ovis account. Sign in, or connect over the same Wi-Fi or Tailscale.");
  if (pass && status.phase === "online" && pass.state !== "ok" && pass.relay !== null && pass.relay !== "ok" && pass.enforce_at !== null) {
    return t("Online. Sign in to keep using the Ovis relay after {date}. Same Wi-Fi, Tailscale and your own relay keep working without an account.", { date: new Date(pass.enforce_at).toLocaleDateString() });
  }
  switch (status.phase) {
    case "off": return t("Off. Nothing goes through the relay.");
    case "connecting": return t("Connecting…");
    case "online":
      return t("Online · Incoming connections to this PC ({n})", { n: status.sessions });
    case "error":
    default: return t("Error: {message}", { message: status.error ?? t("Could not reach the relay.") });
  }
}

/**
 * In the app it opens as one more PC of the app's list (HerdrShell.open, labelled with the offer's
 * name); in a browser this tab goes to the hosted shell, which pairs the phone and keeps its key there.
 */
export async function openOwnOffer(url: string): Promise<void> {
  if (hasNativePlugin("HerdrShell")) {
    const offer = decodeOffer(url);
    if (offer === null) throw new Error("The relay's offer carries no pairing.");
    const scope = url.slice(0, url.indexOf("#"));
    await callNative("HerdrShell", "open", { url, scope, ...(offer.name === undefined ? {} : { name: offer.name }) });
    return;
  }
  window.location.assign(url);
}

/**
 * Settings → Devices and PCs → More settings → Devices and access, in sight while the relay is on: whether a device on
 * the relay moves to a direct carrier, on this PC's home network or Tailscale address (docs/relay.md, "Direct on the
 * same network"); off unless turned on, so a relay connection stays on the relay.
 */
export function RelayDirectRow({ relay, readOnly }: { relay: RelayState; readOnly: boolean }) {
  const t = useT();
  const [failure, setFailure] = useState<string | null>(null);
  const direct = relay.status?.direct;
  if (direct === undefined || relay.status?.phase === "off") return null;
  const change = (on: boolean) => {
    setFailure(null);
    relay.request({ direct: on }).catch((reason: unknown) => setFailure(failureText(reason)));
  };
  return (
    <SettingsRow label={t("Direct connection")} keywords={`Wi-Fi Tailscale LAN ${t("Same Wi-Fi, home network, local network")}`} description={<>
      {direct.on ? t("The Ovis app on a phone that reaches this PC on the same Wi-Fi or over Tailscale moves to a direct connection: faster, and this PC listens for it on those addresses.")
        : t("Relay connections stay on the relay.")}
      {direct.on && direct.firewall && <FirewallLine firewall={direct.firewall} />}
      {failure !== null && <span className="settings-hint relay-error" role="alert">{failure}</span>}
    </>}>
      {!readOnly && <Toggle label={t("Direct connection")} checked={direct.on} disabled={relay.pending} onChange={change} />}
    </SettingsRow>
  );
}

/** What keeps phones off the direct port, as the PC read its firewall, with the one command that opens it. */
function FirewallLine({ firewall }: { firewall: DirectFirewall }) {
  const t = useT();
  return (
    <span className="relay-firewall mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs [&_.command-to-copy]:flex-[1_1_14rem]">
      <span className="relay-firewall-say inline-flex items-center gap-1 [&_svg]:h-[1.1em] [&_svg]:w-[1.1em] [&_svg]:flex-none [&_svg]:text-danger-text"><ShieldAlert aria-hidden="true" />{firewall.state === "blocked"
        ? t("A firewall on this PC is blocking port {port}:", { port: firewall.port })
        : t("A firewall on this PC may be blocking port {port}:", { port: firewall.port })}</span>
      <CommandToCopy command={firewall.command} oneLine />
    </span>
  );
}

let relayAnnouncing = false;

/**
 * The relay tab's QR codes on this page (RelayPairing `qrOnly`), each as what it does when another relay QR code has
 * a code: it asks for its own again.
 */
const relayTabQrCodes = new Set<(code: string | undefined) => void>();
function askRelayTabQrCodes(code: string | undefined): void {
  for (const askAgain of [...relayTabQrCodes]) askAgain(code);
}
function announceFromRelay(code: AnnouncedCode): void {
  relayAnnouncing = true;
  try { announcePairingCode(code); } finally { relayAnnouncing = false; }
}

/**
 * The QR code and pairing link of the pending pairing offer, counted down to its expiry.
 * `qrOnly`: the QR code alone, with New code (`x-ovis-no-account-only`).
 * `compact`: QR code + Copy link + New code + This PC's ID (used inside Add a connection when no account service is active).
 */
export function RelayPairing({ phone = false, compact = false, qrOnly = false, onInAccount, onOffer }: { phone?: boolean; compact?: boolean; qrOnly?: boolean; onInAccount?: (() => void) | undefined; onOffer?: (offer: RelayOffer) => void }) {
  const t = useT();
  const [offer, setOffer] = useState<RelayOffer | null>(null);
  const [left, setLeft] = useState("");
  const [state, setState] = useState<"minting" | "live" | "expired" | "failed">("minting");
  const [failure, setFailure] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const announcing = useRef(false);
  const shown = useRef<string | null>(null);
  const quiet = useRef(false);
  const heard = useRef<string | null>(null);
  const taken = useRef(0);
  const again = () => setGeneration((value) => value + 1);
  const refused = useRef(onInAccount);
  refused.current = onInAccount;
  const drawn = useRef(onOffer);
  drawn.current = onOffer;

  useEffect(() => {
    let cancelled = false;
    let finishing: number | undefined;
    const asked = taken.current;
    const silent = quiet.current;
    quiet.current = false;
    setState("minting");
    requestRelayOffer({ noAccountOnly: qrOnly }).then((next) => {
      if (cancelled || asked !== taken.current) {
        if (!qrOnly) askRelayTabQrCodes(decodeOffer(next.url)?.code);
        return;
      }
      setOffer(next);
      drawn.current?.(next);
      setState("live");
      const code = decodeOffer(next.url)?.code;
      const differs = qrOnly && code !== heard.current;
      shown.current = code ?? null;
      if (code !== undefined && (!silent || differs)) {
        announcing.current = true;
        try { announceFromRelay({ code, expires_at: next.expires_at, ...(qrOnly ? { qrOnly: true } : {}) }); } finally { announcing.current = false; }
      }
    }, (reason: unknown) => {
      if (cancelled || asked !== taken.current) return;
      setOffer(null);
      if (qrOnly && reason instanceof ApiError && reason.code === "pairing_finishing") {
        finishing = window.setTimeout(again, reason.retryAfterMs ?? 1000);
        return;
      }
      if (reason instanceof ApiError && (reason.code === "in_account" || reason.code === "no_account_named") && refused.current !== undefined) {
        refused.current();
        return;
      }
      setFailure(failureText(reason));
      setState("failed");
    });
    return () => { cancelled = true; window.clearTimeout(finishing); };
  }, [generation, qrOnly]);

  // a window of this browser ended the code this QR code shows (they share the PC's one pending code): a new one
  useEffect(() => {
    if (!qrOnly || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(QR_CODE_ENDED_CHANNEL);
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (event.data !== shown.current) return;
      shown.current = null;
      setOffer(null);
      again();
    };
    return () => channel.close();
  }, [qrOnly]);

  useEffect(() => {
    const follow = (code: string | undefined) => {
      heard.current = code ?? null;
      if (code === undefined || code !== shown.current) { quiet.current = true; again(); }
    };
    const onCode = (event: Event) => {
      if (announcing.current) return;
      const announced = (event as CustomEvent<AnnouncedCode | undefined>).detail;
      if (relayAnnouncing) {
        if (!qrOnly && announced?.qrOnly === true) {
          const had = shown.current;
          taken.current += 1;
          shown.current = null;
          setOffer(null);
          setState("expired");
          if (had !== null) askRelayTabQrCodes(had);
          return;
        }
        follow(announced?.code);
        return;
      }
      again();
    };
    window.addEventListener(PAIRING_CODE_EVENT, onCode);
    if (qrOnly) relayTabQrCodes.add(follow);
    return () => {
      window.removeEventListener(PAIRING_CODE_EVENT, onCode);
      relayTabQrCodes.delete(follow);
    };
  }, [qrOnly]);

  useEffect(() => {
    if (offer === null) return;
    let wasLive = false;
    const tick = () => {
      const ms = Date.parse(offer.expires_at) - Date.now();
      if (ms <= 0) {
        setOffer(null);
        // a code that ran out while shown is replaced by itself; one that arrived already expired
        // (the PC's clock and this one apart) is not, or the asking would never end
        if (wasLive) again(); else setState("expired");
        return;
      }
      wasLive = true;
      setLeft(`${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [offer]);

  const renew = async () => {
    setState("minting");
    if (qrOnly) {
      try {
        const ended = shown.current;
        if (ended !== null && (await endPairing(ended)).cancelled) tellOtherWindowsQrCodeEnded(ended);
        again();
      } catch (reason) {
        setOffer(null);
        setFailure(t("The old code could not be ended, so it may still work until it runs out: {message} New code tries again.", { message: failureText(reason) }));
        setState("failed");
      }
      return;
    }
    try {
      const code = await startPairing();
      announcing.current = true;
      try { announceFromRelay(code); } finally { announcing.current = false; }
      again();
    } catch (reason) {
      setOffer(null);
      setFailure(failureText(reason));
      setState("failed");
    }
  };

  const serverId = offer === null ? null : decodeOffer(offer.url)?.server_id ?? null;
  const pcId = serverId !== null && <ThisPcId id={serverId} />;
  const newCode = <button type="button" className="btn" disabled={state === "minting"} aria-busy={state === "minting" || undefined} onClick={() => void renew()}><RefreshCw aria-hidden="true" />{t("New code")}</button>;

  if (qrOnly) return (
    <div className="relay-pairing-compact relay-pairing-qr-only" role="status">
      <div className="compact-pair">
        {offer !== null ? <QrCode value={offer.url} label={t("QR code that pairs a phone through the relay")} size={132} /> : <div className="compact-pair-qr-empty" role="status">{state === "minting" ? t("Getting a code…") : ""}</div>}
        <div className="compact-pair-side">
          <p className="settings-description">
            {state === "live" && t("Expires in {time}.", { time: left })}
            {state === "expired" && t("This code expired.")}
          </p>
          <div className="compact-pair-actions">
            {newCode}
          </div>
        </div>
      </div>
      {state === "failed" && failure !== null && <p className="settings-hint relay-error" role="alert">{failure}</p>}
    </div>
  );

  if (compact) return (
    <div className="relay-pairing-compact" role="status">
      <div className="compact-pair">
        {offer !== null ? <QrCode value={offer.url} label={t("QR code that pairs a phone through the relay")} size={132} /> : <div className="compact-pair-qr-empty" role="status">{state === "minting" ? t("Getting a code…") : ""}</div>}
        <div className="compact-pair-side">
          <p className="settings-description">
            {state === "live" && t("Expires in {time}.", { time: left })}
            {state === "expired" && t("This code expired.")}
          </p>
          <div className="compact-pair-actions">
            {offer !== null ? <ShareLink url={offer.url} copyLabel={t("Copy link")}>{newCode}</ShareLink> : newCode}
          </div>
        </div>
      </div>
      {pcId}
      {state === "failed" && failure !== null && <p className="settings-hint relay-error" role="alert">{failure}</p>}
    </div>
  );

  const countdown = (
    <>
      {state === "live" && t("Expires in {time}.", { time: left })}
      {state === "expired" && t("This code expired.")}
      {state === "minting" && t("Getting a code…")}
    </>
  );
  if (phone) return (
    <div className="relay-pairing-phone" role="status">
      <p className="settings-label">{t("Connect another device")}</p>
      <p className="settings-description">{t("Send it this link, or show it the QR code. It opens Ovis there and pairs it with this PC.")} {countdown}</p>
      {state === "failed" && failure !== null && <p className="settings-hint relay-error" role="alert">{failure}</p>}
      {offer !== null && <ShareLink url={offer.url} copyLabel={t("Copy link")}>{newCode}</ShareLink>}
      {offer === null && <div className="phone-actions">{newCode}</div>}
      {offer !== null && <QrReveal value={offer.url} label={t("QR code that pairs a phone through the relay")} hint={t("Scan it with the other device's camera.")} />}
      {pcId}
    </div>
  );
  return (
    <div className="settings-item relay-pairing" role="status">
      {offer !== null && <QrCode value={offer.url} label={t("QR code that pairs a phone through the relay")} />}
      <div className="relay-pairing-text">
        <p className="settings-label">{t("Scan it with the phone's camera")}</p>
        <p className="settings-description">
          {t("It opens Ovis on the phone and pairs it with this PC.")}{" "}
          {countdown}
        </p>
        {state === "failed" && failure !== null && <p className="settings-hint relay-error" role="alert">{failure}</p>}
        {offer !== null ? <ShareLink url={offer.url} copyLabel={t("Copy link")}>{newCode}</ShareLink> : <div className="phone-actions">{newCode}</div>}
        {pcId}
      </div>
    </div>
  );
}

function ThisPcId({ id }: { id: string }) {
  const t = useT();
  return (
    <div className="relay-pairing-id">
      <p className="settings-description">{t("This PC's ID")}</p>
      <KeyId id={id} label={t("This PC's ID")} />
    </div>
  );
}
