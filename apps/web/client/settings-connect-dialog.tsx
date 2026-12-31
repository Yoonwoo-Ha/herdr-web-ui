import { Check, Copy, Laptop, LoaderCircle, RefreshCw, Server, Smartphone, X } from "lucide-react";
import { type FormEvent, type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { copy } from "./copy.ts";
import { SMALL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { codeOf, endAtPc, type Access, type Held, hostOf, isStep, MACHINE_HEADERS, MUTATE_HEADERS, type PairedDevice, type PairingCode, phoneAddress, type RelayStatus, RelayWay, relayText, TailscaleStep, UPDATE_HEADERS, useAccess, whyNot } from "./settings-connect.tsx";
import { dw } from "./settings-devices-words.ts";
import { AlertBox, BTN, BTN_PRIMARY, formatCountdown, INPUT, readError, stepRadio } from "./settings-parts.tsx";
import { SshWay } from "./settings-ssh.tsx";
import { use } from "./used.ts";
import { fetch } from "./way.ts";
import { Window } from "./window.tsx";
import { t } from "./words.ts";

interface RelayOffer { url: string; expires_at: string; pairing?: { id: string } }
/** What of it is wanted first: a device that comes here, the same by Tailscale, or another PC to be added. */
export type Opening = "device" | "tailscale" | "pc";
interface ConnectProps {
  own: PcView; opening: Opening; /** The addresses of the PCs that are here already. */ added: readonly string[];
  /** null: the PC has none, or does not tell; undefined: it has not told yet. */ relay: RelayStatus | null | undefined;
  /** This page is not here through the relay itself, which alone may turn it on. */ relayDirect: boolean;
  /** This browser is let in only because no device is paired yet. */ openGate: boolean; /** Whether the PC has told how this browser is let in. */ asksHow: "loading" | "failed" | null; retryHow: () => void; closesGate: boolean; onlyRelay: boolean;
  /** Which device has used the code. */ news: string | null; onAccess: (access: Access) => void;
  /** Each says why it was not done, or null. */ pairSelf: () => Promise<string | null>; startRelay: () => Promise<string | null>;
  onPaired: () => void; onClose: () => void;
}
const TRACK = "flex gap-0.5 rounded-md bg-track p-0.5 shadow-sunk", THUMB = "bg-tab font-semibold text-strong shadow-thumb", RESTS = "text-dim hover:text-text";
const ADD = "connect-add-pc";

/** Connect: a device to this PC, or another PC to it. */
export function ConnectDialog({ onClose, ...props }: ConnectProps) {
  const { own, opening, onAccess } = props, [tab, setTab] = useState<"device" | "pc">(opening === "pc" ? "pc" : "device"), [watched, setWatched] = useState(false), [access, setAccess] = useAccess(own.address, watched), [adding, setAdding] = useState({ busy: false, may: false });
  useEffect(() => { if (access) onAccess(access); }, [access, onAccess]);
  const ways = { ...props, access, setAccess, setWatched };
  return (
    <Window title={dw.devices.addConnection} wide onClose={onClose} foot={tab === "pc" && <>
      <button type="button" className={BTN} onClick={onClose}>{t.cancel}</button>
      <button type="submit" {...use("connect_add_pc")} form={ADD} className={BTN_PRIMARY} disabled={!adding.may || adding.busy}>{adding.busy ? dw.devices.connectingPc : dw.devices.connectPc}</button>
    </>}>
      <div className="flex-none px-5 pt-1"><div role="tablist" className={TRACK}>{([["device", Smartphone, dw.devices.tabDevice], ["pc", Laptop, dw.devices.tabPc]] as const).map(([id, Icon, label]) => <button key={id} type="button" {...use(`connect_tab_${id}`)} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`flex min-h-8.5 flex-1 items-center justify-center gap-2 rounded-sm px-2.5 text-sm touch:min-h-11 ${tab === id ? THUMB : RESTS}`}><Icon size={15} className="flex-none" aria-hidden="true" />{label}</button>)}</div></div>
      <div className="scrolls flex flex-1 flex-col gap-3 py-4 pr-3 pl-5">
        {/* what a device can use goes on while somebody looks at the other one */}
        <DeviceWays {...ways} shown={tab === "device"} />
        {tab === "pc" && <AddPc {...ways} onAdding={setAdding} />}
      </div>
    </Window>
  );
}

interface WaysProps extends Omit<ConnectProps, "onClose" | "onAccess"> { access: Access | null | undefined; setAccess: (access: Access) => void; setWatched: (watched: boolean) => void }

/** A QR code with its six digits: the PC keeps one of them, whichever way it leads. The way that opens first is an address of this PC, and without one the relay. */
function DeviceWays({ own, opening, relay, relayDirect, openGate, asksHow, retryHow, closesGate, onlyRelay, news, pairSelf, startRelay, onPaired, access, setAccess, setWatched, shown }: WaysProps & { shown: boolean }) {
  const [code, setCode] = useState<PairingCode | null>(null), [offer, setOffer] = useState<RelayOffer | null>(null), [isExpired, setExpired] = useState(false);
  const [busy, setBusy] = useState<"code" | "link" | "cancel" | "relay" | null>(null), [failed, setFailed] = useState<{ of: "make" | "relay"; message: string } | null>(null);
  const [copied, setCopied] = useState<"link" | "code" | null>(null), [selfPaired, setSelfPaired] = useState(false), [chosen, setChosen] = useState<"relay" | "address" | null>(opening === "tailscale" ? "address" : null);
  /** What is made without another press: whatever a device can scan, or the link once the relay is on. */
  const wanted = useRef<"any" | "link" | null>("any");
  const address = phoneAddress(access), told = address !== undefined && relay !== undefined && asksHow !== "loading", leads = address === null;
  const mayRelay = Boolean(relay && relayDirect && relay.blocked === null), route = mayRelay && chosen ? chosen : address || !mayRelay ? "address" : "relay";
  /** Only `tailscale serve` leads in, and it does not yet: a code could be typed nowhere. */
  const shut = leads && relay?.blocked === "serve_only";
  const step = told && leads && relayDirect && route === "address", asksFirst = openGate && !selfPaired;
  useEffect(() => { if (shown) setWatched(step); }, [shown, step, setWatched]);
  const [tickNow, setTickNow] = useState(() => Date.now());
  /** The devices from before the code was made: any other one has used it. */
  const before = useRef<ReadonlySet<string>>(new Set()), held = useRef<Held | null>(null), turn = useRef(0);

  /** Off the page. */
  const clear = useCallback(() => { held.current = null; setCode(null); setOffer(null); }, []);
  /** The PC takes one for ten minutes: where nobody sees it any more, it takes it no longer. */
  const drop = useCallback(() => { if (held.current) void endAtPc(own.address, held.current).catch(() => {}); clear(); }, [own.address, clear]);
  useEffect(() => {
    // one that is still on its way is ended as it comes. The browser may bring the page back as it was, without it
    const leave = (): void => { turn.current += 1; drop(); };
    addEventListener("pagehide", leave);
    return () => { removeEventListener("pagehide", leave); leave(); };
  }, [drop]);

  useEffect(() => {
    if (!code && !offer) return;
    const tick = () => {
      const now = Date.now(); setTickNow(now);
      if (Date.parse((code ?? offer)!.expires_at) <= now) { clear(); setExpired(true); }
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [code, offer, clear]);

  const paired = useCallback(async (): Promise<ReadonlySet<string> | Response> => {
    const r = await fetch(`${own.address}/api/devices`, { cache: "no-store" });
    return r.ok ? new Set(((await r.json() as { devices?: PairedDevice[] }).devices ?? []).filter((d) => !d.through_account).map((d) => d.id)) : r;
  }, [own.address]);
  useEffect(() => {
    if (!code && !offer) return;
    let active = true;
    const poll = async () => {
      if (document.hidden || !active) return;
      try {
        const now = await paired();
        if (!active) return;
        // the page finds out itself that this device is let in no more
        if (now instanceof Response) return now.status === 401 ? onPaired() : undefined;
        if ([...now].some((id) => !before.current.has(id))) { drop(); setExpired(false); onPaired(); }
      } catch { /* retry next tick */ }
    };
    const timer = setInterval(() => void poll(), 1000);
    void poll();
    return () => { active = false; clearInterval(timer); };
  }, [code, offer, paired, drop, onPaired]);

  /** A browser that is let in only while no device is paired pairs itself before the first one. */
  const staysIn = async (of: "make" | "relay"): Promise<boolean> => {
    if (!asksFirst) return true;
    const why = await pairSelf();
    if (why !== null) setFailed({ of, message: why }); else setSelfPaired(true);
    return why === null;
  };
  const make = async (what: "code" | "link"): Promise<void> => {
    const mine = turn.current, no = (message: string): void => setFailed({ of: "make", message });
    wanted.current = null;
    setBusy(what); setFailed(null); setExpired(false);
    try {
      // the device that uses it ends what lets this browser in
      if (!await staysIn("make")) return;
      // before it is made: whoever uses it at once is among them otherwise
      const known = await paired();
      if (known instanceof Response) return no(await whyNot(known, dw.devices.loadFailed));
      if (mine !== turn.current) return;
      const r = what === "code" ? await fetch(`${own.address}/api/devices/pair/start`, { method: "POST", headers: MUTATE_HEADERS, body: "{}" })
        // one of its own: the link would carry a code that another window shows, and end it with this one
        : await fetch(`${own.address}/api/relay/offer`, { method: "POST", headers: { ...UPDATE_HEADERS, "x-ovis-pairing": "new" } });
      if (!r.ok) return no(await whyNot(r, t.notDone));
      const made = await r.json() as PairingCode | RelayOffer, is = "code" in made ? { code: made.code } : made.pairing ? { id: made.pairing.id } : null;
      if (mine !== turn.current) { if (is) await endAtPc(own.address, is); return; }
      held.current = is; before.current = known;
      setTickNow(Date.now()); setCopied(null);
      setCode("code" in made ? made : null); setOffer("code" in made ? null : made);
    } catch { no(t.maybeDone); } finally { setBusy(null); }
  };
  const cancel = async (): Promise<void> => {
    const what = held.current;
    if (!what) return clear();
    setBusy("cancel"); setFailed(null);
    try { const r = await endAtPc(own.address, what); if (r.ok) clear(); else setFailed({ of: "make", message: await whyNot(r, t.notDone) }); } catch { setFailed({ of: "make", message: t.maybeDone }); } finally { setBusy(null); }
  };
  const turnOn = async (): Promise<void> => {
    // as it comes on the PC closes its gate, and takes a code from before no longer
    drop();
    setBusy("relay"); setFailed(null); setExpired(false);
    try {
      if (!await staysIn("relay")) return;
      const why = await startRelay();
      if (why === null) wanted.current = "link"; else setFailed({ of: "relay", message: why });
    } finally { setBusy(null); }
  };
  const isOnline = mayRelay && relay?.phase === "online", isReady = route === "relay" ? isOnline : Boolean(address);
  useEffect(() => {
    if (busy !== null || !shown || !told || !isReady || wanted.current === null) return;
    // before this browser pairs itself somebody reads what that ends; and what stands here already leads by this way too
    if ((asksFirst && wanted.current === "any") || (route === "address" && code)) wanted.current = null;
    else void make(route === "relay" ? "link" : "code");
  }, [busy, shown, told, isReady, asksFirst, route, code]);
  const goBy = (to: "relay" | "address"): void => {
    if (to === route) return;
    // a QR code leads by one way alone; six digits that somebody types stay good
    if (offer || address) drop();
    setFailed(null); setExpired(false); setChosen(to);
    wanted.current = "any";
  };
  if (!shown) return null;

  const until = formatCountdown((code ?? offer)?.expires_at ?? "", tickNow)?.padStart(5, "0"), left = until && <span role="timer" className="rounded-full bg-key px-2 py-0.5 font-mono text-xs text-dim tabular-nums">{until}</span>;
  const link = route === "relay" ? offer?.url : code && address ? `${address.replace(/\/$/, "")}/?pair=${code.code}` : undefined, digits = code?.code ?? (offer && codeOf(offer.url));
  const byTailscale = !address || /\.ts\.net$/.test(hostOf(address)) ? "Tailscale" : dw.devices.address, copies = (what: "link" | "code", text: string) => (): void => { void copy(text).then((ok) => { if (ok) setCopied(what); }); };
  const alert = failed?.of === "make" && <p role="alert" className="text-xs text-blocked wrap-anywhere">{failed.message}</p>;
  const stage = <div className="flex flex-col gap-3 self-stretch rounded-lg border border-hair bg-frame p-3.5 shadow-edge">
    <div className="flex min-h-6 items-center justify-between gap-2"><span className="inline-flex items-center gap-1.5 rounded-full bg-done-soft px-2.5 py-0.5 text-xs font-medium text-done"><span className="size-1.75 rounded-full bg-done" aria-hidden="true" />{route === "relay" ? dw.devices.relay : byTailscale}</span>{link && left}</div>
    <div className="flex min-h-52 flex-col items-center justify-center gap-3">
      {link ? <QrSvg value={link} label={route === "relay" ? dw.devices.relayQrLabel : dw.devices.qrLabel} size={208} />
        : busy === "code" || busy === "link" ? <p role="status" className="flex items-center gap-2 text-xs text-dim"><LoaderCircle size={15} className="flex-none animate-spin text-accent" aria-hidden="true" />{dw.devices.gettingCode}</p>
        : <>
          {isExpired && <p role="status" className="text-xs text-dim">{dw.devices.codeExpired}</p>}
          {asksFirst && <p className="text-center text-xs text-dim">{dw.devices.gateNote}</p>}
          <button type="button" {...use("connect_show_qr")} className={BTN_PRIMARY} disabled={busy !== null} onClick={() => void make(route === "relay" ? "link" : "code")}>{dw.devices.showQr}</button>
        </>}
    </div>
    {link && <div className="flex flex-wrap justify-center gap-2">
      <button type="button" {...use("connect_copy_link")} className={BTN} onClick={copies("link", link)}>{copied === "link" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}{copied === "link" ? dw.devices.copied : dw.devices.copyLink}</button>
      <button type="button" {...use("connect_show_qr")} className={BTN} disabled={busy !== null} onClick={() => void make(route === "relay" ? "link" : "code")}><RefreshCw size={14} aria-hidden="true" />{dw.devices.newQr}</button>
    </div>}
  </div>;
  return <>
    {news && !code && !offer && <p role="status" className="text-xs text-done">{news}</p>}
    {!told ? <p role="status" className="text-xs text-dim">{dw.devices.loading}</p> : asksHow === "failed" ? <div className="rounded-lg border border-hair bg-frame shadow-edge"><AlertBox message={t.notDone} retryLabel={dw.github.retry} onRetry={retryHow} /></div> : <>
      {leads && !relayDirect && <p className="text-sm text-strong">{dw.devices.onPc}</p>}
      {route === "relay" && relay ? <div className={isOnline ? "flex flex-col gap-3" : "flex flex-col items-start gap-3 rounded-lg border border-hair bg-frame p-4 shadow-edge"}>
        <RelayWay relay={relay} first {...{ closesGate }} only={onlyRelay} busy={busy !== null} failed={failed?.of === "relay" ? failed.message : null} turnOn={() => void turnOn()}>{stage}</RelayWay>
      </div> : address ? stage : step && <div className="flex flex-col items-start gap-3 rounded-lg border border-hair bg-frame p-4 shadow-edge">
        {relay?.blocked && <p role="status" className="text-xs text-dim wrap-anywhere">{relayText(relay)}</p>}
        <TailscaleStep at={own.address} access={access ?? null} onAccess={setAccess} />
      </div>}
      {alert}
      {selfPaired && <p role="status" className="text-xs text-done">{dw.devices.selfFirst}</p>}
      {/* beside a QR code its own digits; where there is none yet, digits for whoever types them */}
      {!shut && (digits || (!offer && !address)) && <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg bg-well py-2 pr-2 pl-4 shadow-sunk" title={leads ? dw.devices.typeCode : undefined}>
        <div className="flex min-w-0 flex-1 basis-32 flex-col"><span className="text-xs font-medium text-dim">{dw.devices.code}</span>{leads && <span className="sr-only">{dw.devices.typeCode}</span>}{!link && isExpired && !isReady && <span role="status" className="text-xs text-dim">{dw.devices.codeExpired}</span>}</div>
        {digits ? <div className="flex flex-none items-center gap-1">{!link && left}<output className="px-1.5 font-mono text-lg font-semibold tracking-widest text-strong tabular-nums select-all">{`${digits.slice(0, 3)} ${digits.slice(3)}`}</output>
          <button type="button" {...use("connect_copy_code")} className={SMALL} aria-label={copied === "code" ? dw.devices.copied : dw.devices.copyCode} title={copied === "code" ? dw.devices.copied : dw.devices.copyCode} onClick={copies("code", digits)}>{copied === "code" ? <Check size={14} className="text-done" aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}</button>
          <button type="button" className={SMALL} disabled={busy !== null} aria-label={dw.devices.cancelCode} title={dw.devices.cancelCode} onClick={() => void cancel()}><X size={14} aria-hidden="true" /></button></div>
          : <button type="button" {...use("connect_get_code")} className={BTN} disabled={busy !== null} onClick={() => void make("code")}>{busy === "code" && !isReady ? dw.devices.gettingCode : dw.devices.getCode}</button>}
        {digits && address && <span className="-mt-1 basis-full font-mono text-2xs text-dim select-all wrap-anywhere">{hostOf(address) || address}</span>}
      </div>}
      {mayRelay && <div className="flex items-center justify-between gap-3 rounded-lg border border-hair bg-frame py-1.5 pr-1.5 pl-4 shadow-edge">
        <span className="text-xs font-medium text-dim">{dw.devices.route}</span>
        {/* as the relay comes on it ends the code of another way */}
        <div role="radiogroup" aria-label={dw.devices.route} className="flex gap-1" onKeyDown={stepRadio}>{([["relay", dw.devices.relay], ["address", byTailscale]] as const).map(([to, label]) => <button key={to} type="button" {...use("connect_route")} role="radio" aria-checked={route === to} tabIndex={route === to ? 0 : -1} disabled={busy !== null || (to === "address" && leads && relay?.phase === "connecting")} onClick={() => goBy(to)} className={`min-h-7.5 rounded-sm px-3 text-xs font-medium disabled:opacity-50 touch:min-h-11 ${route === to ? "bg-accent-soft text-accent" : RESTS}`}>{label}</button>)}</div>
      </div>}
    </>}
  </>;
}

/** A PC that this one knows of, as apps/host/services/machines/ssh-candidates.ts tells it. */
interface Candidate { name: string; destination: string; source: "ssh_config" | "tailscale"; tailnet?: string }

/** The PC gives neither its list nor another PC to a browser that only its open gate lets in, or the relay (apps/host/services/access/permission-manager.ts): it is asked for nothing before. */
function AddPc({ openGate, asksHow, retryHow, relayDirect, pairSelf, ...rest }: Parameters<typeof AddPcHere>[0]) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [by, setBy] = useState<"address" | "ssh">("address"), { onAdding, setWatched } = rest, may = !openGate && asksHow === null && relayDirect;
  useEffect(() => { if (!may) onAdding({ busy: false, may: false }); if (!may || by === "ssh") setWatched(false); }, [may, by, onAdding, setWatched]);
  if (may) return <>
    <div className="flex items-center justify-between gap-3 rounded-lg border border-hair bg-frame py-1.5 pr-1.5 pl-4 shadow-edge">
      <span className="text-xs font-medium text-dim">{dw.devices.route}</span>
      <div role="radiogroup" aria-label={dw.devices.route} className="flex gap-1" onKeyDown={stepRadio}>{([["address", dw.devices.address], ["ssh", "SSH"]] as const).map(([to, label]) => <button key={to} type="button" {...use("connect_route")} role="radio" aria-checked={by === to} tabIndex={by === to ? 0 : -1} onClick={() => setBy(to)} className={`min-h-7.5 rounded-sm px-3 text-xs font-medium touch:min-h-11 ${by === to ? "bg-accent-soft text-accent" : RESTS}`}>{label}</button>)}</div>
    </div>
    {by === "ssh" ? <SshWay form={ADD} onAdding={onAdding} /> : <AddPcHere {...{ openGate, asksHow, retryHow, relayDirect, pairSelf }} {...rest} />}
  </>;
  if (asksHow === "loading") return <p role="status" className="text-xs text-dim">{dw.devices.loading}</p>;
  if (asksHow === "failed") return <div className="rounded-lg border border-hair bg-frame shadow-edge"><AlertBox message={t.notDone} retryLabel={dw.github.retry} onRetry={retryHow} /></div>;
  if (!relayDirect) return <p className="text-sm text-strong">{dw.devices.onPc}</p>;
  const pair = async (): Promise<void> => { setBusy(true); setError(null); try { setError(await pairSelf()); } finally { setBusy(false); } };
  return <div className="flex flex-col items-start gap-3 rounded-lg border border-hair bg-frame p-4 shadow-edge">
    <div><p className="text-sm font-medium text-strong">{dw.devices.thisDeviceUnpaired}</p><p className="text-xs text-dim">{dw.devices.openGateNote}</p></div>
    <button type="button" {...use("connect_pair_self")} className={BTN_PRIMARY} disabled={busy} onClick={() => void pair()}>{busy ? dw.devices.pairingSelf : dw.devices.pairSelf}</button>
    {error && <p role="alert" className="text-xs text-blocked wrap-anywhere">{error}</p>}
  </div>;
}

function AddPcHere({ own, added, access, setAccess, setWatched, onAdding }: WaysProps & { onAdding: (now: { busy: boolean; may: boolean }) => void }) {
  const [address, setAddress] = useState(""), [code, setCode] = useState(""), [busy, setBusy] = useState<string | null>(null), [error, setError] = useState<string | null>(null), [done, setDone] = useState<string | null>(null), [known, setKnown] = useState<readonly Candidate[]>([]);
  const asked = useRef<string | null>(null), field = useRef<HTMLInputElement>(null), secure = window.isSecureContext, needs = isStep(access);
  useEffect(() => { setWatched(needs); }, [needs, setWatched]);
  useEffect(() => { onAdding({ busy: busy !== null, may: address.trim() !== "" && secure }); }, [busy, address, secure, onAdding]);
  useEffect(() => {
    let live = true;
    void fetch(`${own.address}/api/machines/ssh-candidates`, { cache: "no-store" }).then(async (r) => { if (!r.ok) return; const { pcs } = await r.json() as { pcs?: Candidate[] }; if (live && Array.isArray(pcs)) setKnown(pcs); }).catch(() => {});
    return () => { live = false; };
  }, [own.address]);
  /** A PC is added by its address alone: of these the ones on this PC's own Tailscale have one. */
  const found = useMemo(() => { const seen = new Set(added.map(hostOf)); return known.flatMap(({ name, destination, source, tailnet }) => { const host = tailnet ?? (source === "tailscale" ? destination : null); if (!host || seen.has(host)) return []; seen.add(host); return [{ name, host }]; }); }, [known, added]);

  const add = async (target: string, digits: string): Promise<void> => {
    if (!target || busy !== null || !secure) return;
    setBusy(target); setError(null); setDone(null);
    // what is said of one address is not said of the next one that is typed meanwhile
    asked.current = target;
    const current = (): boolean => asked.current === target;
    try {
      const r = await fetch("/api/machines/address", { method: "POST", headers: MACHINE_HEADERS, body: JSON.stringify({ address: target, code: digits }) });
      if (!r.ok) {
        const err = await readError(r, dw.devices.addrErrors["fallback"]!);
        if (!current()) return;
        setError(dw.devices.addrErrors[err.code?.startsWith("address_pc_") ? err.code.slice("address_pc_".length) : ""] ?? err.message);
        if (err.code === "address_pc_code") field.current?.focus();
        return;
      }
      const body = await r.json() as { machine?: { name?: string } };
      if (!current()) return;
      setCode(""); setAddress(""); setDone(dw.devices.pcAdded(body.machine?.name ?? target));
    } catch { if (current()) setError(dw.devices.addrErrors["fallback"]!); } finally { setBusy(null); }
  };
  /** By one press, and where that PC wants its code after all, with its address written down for it. */
  const addFound = (host: string): void => { const target = `https://${host}`; setAddress(target); setCode(""); void add(target, ""); };
  const head = (text: string, more?: ReactNode): ReactNode => <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs font-medium text-dim">{text}{more}</span>;
  return <>
    {found.length > 0 ? <section className="flex flex-col gap-2">
      <h3 className="flex items-center justify-between gap-2 text-xs font-medium text-dim">{dw.devices.foundPcs}<span className="rounded-full bg-key px-2 py-0.5 text-2xs">Tailscale</span></h3>
      <ul className="flex max-h-56 flex-col gap-1.5 overflow-y-auto rounded-lg bg-well p-1.5 shadow-sunk">{found.map(({ name, host }) => <li key={host} className="flex flex-none items-center gap-3 rounded-md bg-frame py-2 pr-2 pl-3">
        <Server size={16} className="flex-none text-dim" aria-hidden="true" /><div className="min-w-0 flex-1"><p className="text-sm font-medium text-strong wrap-anywhere">{name}</p><p className="font-mono text-2xs text-dim wrap-anywhere">{host}</p></div>
        <button type="button" {...use("connect_add_found")} className={`${BTN} flex-none`} disabled={busy !== null || !secure} aria-label={dw.devices.addFound(name)} onClick={() => addFound(host)}>{busy === `https://${host}` ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : dw.devices.add}</button>
      </li>)}</ul>
    </section> : needs && <div className="flex flex-col items-start gap-2 rounded-lg bg-well p-4 shadow-sunk"><TailscaleStep at={own.address} access={access!} onAccess={setAccess} /></div>}
    <form id={ADD} className="flex flex-col gap-3 rounded-lg border border-hair bg-frame p-4 shadow-edge" onSubmit={(e: FormEvent) => { e.preventDefault(); void add(address.trim(), code); }}>
      <label className="flex flex-col gap-1.5">{head(dw.devices.address)}<input className={`${INPUT} w-full font-mono`} type="url" inputMode="url" aria-label={dw.devices.pcAddress} value={address} placeholder="https://" autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => { setCode(""); asked.current = null; setError(null); setDone(null); setAddress(e.target.value); }} /></label>
      <label className="flex flex-col gap-1.5">{head(dw.devices.code, <span className="font-normal">{dw.devices.codeOptional}</span>)}<SixDigits field={field} value={code} disabled={busy !== null || !secure} onChange={setCode} /></label>
      {!secure && <p className="text-xs text-dim">{dw.devices.needsHttps}</p>}
      {done && <p role="status" className="text-xs text-done">{done}</p>}
      {error && <p role="alert" className="text-xs text-blocked wrap-anywhere">{error}</p>}
    </form>
  </>;
}

/** Six places for six digits, and one field over them all: it is typed, pasted, filled in and read out as any other. */
function SixDigits({ field, value, disabled, onChange }: { field: RefObject<HTMLInputElement | null>; value: string; disabled: boolean; onChange: (digits: string) => void }) {
  const [here, setHere] = useState(false), at = Math.min(value.length, 5);
  return <span className={`relative flex max-w-80 items-center gap-1.5 self-start ${disabled ? "opacity-50" : ""}`}>
    {Array.from({ length: 6 }, (_, i) => <span key={i} aria-hidden="true" className={`grid h-10 w-9.5 flex-none place-items-center rounded-md border bg-input font-mono text-lg font-semibold text-strong shadow-sunk touch:h-11 ${i === 3 ? "ml-2" : ""} ${here && i === at ? "border-accent outline-2 outline-accent-soft" : "border-edge"}`}>{value[i] ?? <span className="text-sm text-faint">·</span>}</span>)}
    {/* it may hold more than six for a moment, as a code is often copied with a space in it */}
    <input ref={field} className="absolute inset-0 size-full bg-transparent text-field text-transparent caret-transparent outline-none selection:bg-transparent" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" aria-label={dw.devices.pairingCode} spellCheck={false} disabled={disabled} value={value}
      onFocus={() => setHere(true)} onBlur={() => setHere(false)} onChange={(e) => onChange(e.target.value.normalize("NFKC").replace(/\D/g, "").slice(0, 6))} />
  </span>;
}

/** Inline SVG QR code: always dark modules on white so phone cameras scan reliably in dark mode. */
function QrSvg({ value, label, size = 148 }: { value: string; label: string; size?: number | undefined }) {
  const { path, cells } = useMemo(() => {
    const qr = qrcode(0, "M"); qr.addData(value); qr.make();
    const n = qr.getModuleCount(); let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { path: d, cells: n + 8 };
  }, [value]);
  return <svg className="block flex-none rounded-lg" viewBox={`0 0 ${cells} ${cells}`} width={size} height={size} role="img" aria-label={label} shapeRendering="crispEdges"><rect width={cells} height={cells} fill="#ffffff" /><path d={path} fill="#000000" /></svg>;
}
