import { Check, ChevronRight, Copy, Ellipsis, Eye, EyeOff, Laptop, LoaderCircle, type LucideIcon, Pencil, Plus, RefreshCw, RotateCw, Server, Smartphone, SquareTerminal, Tablet, Trash2, Unplug, X } from "lucide-react";
import { type ReactNode, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { stayOn } from "./alerts.ts";
import { without } from "./alerts-out.ts";
import { copy } from "./copy.ts";
import { drawn, go, removed } from "./go.ts";
import { useStands } from "./later.ts";
import { type Choice, More } from "./more.tsx";
import { SMALL, TOOL, useNow } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { isAway, isOn, ownOf, pcOf } from "./pcs.ts";
import { ProviderIcon } from "./provider-icon.tsx";
import { LAST, recall, remember } from "./remember.ts";
import { Rename } from "./rename.tsx";
import { AccountCard } from "./settings-account.tsx";
import { AwakeCard } from "./settings-awake.tsx";
import { damagedText, type DamagedLists, endAtPc, hostOf, isStep, MACHINE_HEADERS, MUTATE_HEADERS, type PairedDevice, type PairingCode, phoneAddress, type RelayStatus, relayText, UPDATE_HEADERS, useAccess, whyNot } from "./settings-connect.tsx";
import { ConnectDialog, type Opening } from "./settings-connect-dialog.tsx";
import { dw } from "./settings-devices-words.ts";
import { AlertBox, Badge, BTN, BTN_PRIMARY, Card, Fold, formatBytes, Found, INPUT, pcApi, readError, Row, says, Sought, Toggle, Unreached } from "./settings-parts.tsx";
import { hideOnly, onHidden, settings } from "./settings.ts";
import { SshTrouble } from "./settings-ssh.tsx";
import { ssh } from "./ssh-words.ts";
import { Sure } from "./sure.tsx";
import { letOut } from "./let-out.ts";
import { use } from "./used.ts";
import { ACCOUNT, fetch, HOME, isReached, isRelayed } from "./way.ts";
import { lasted, since } from "./times.ts";
import { language, t } from "./words.ts";

interface HealthAuth { required?: boolean; authenticated: boolean; via?: string; role?: "drive" | "watch"; bearer?: true; own_window?: true }
interface BridgeHealth { auth?: HealthAuth; security?: { token_configured: boolean; pairing_gate: string; bind_scope?: string; observed_ingress?: string }; relay?: RelayStatus }
interface AccountStatus { account: string | null; account_provider?: string; pc_add_required?: boolean; account_gone?: boolean; waiting_for_add?: boolean }
interface AuditInfo { path: string; last_error?: { code?: string } | null }
interface RelayUsage { session: { sent: number; received: number; seconds: number }; today: { sent: number; received: number }; last_7_days: { sent: number; received: number } }
interface Retryable { message: string; retry: () => void }
type Confirm = { busy: boolean; error: string | null } & (
  | { kind: "device"; device: PairedDevice; blocked: boolean }
  | { kind: "pc"; pc: PcView }
  | { kind: "revokeAll" | "signOut" | "resetRelay" | "relayOn" }
);

const canSignOut = (auth: HealthAuth | null): boolean => auth?.authenticated === true && (auth.via === "device" || (auth.via === "token" && auth.bearer !== true));

const KINDS: Readonly<Record<string, LucideIcon>> = { iPhone: Smartphone, Android: Smartphone, iPad: Tablet, Mac: Laptop, Windows: Laptop, Linux: Laptop, Chromebook: Laptop };
/** A device names itself with what it is after it, `Chrome (Mac)`: its sign tells that, and the name reads as one. */
function deviceOf(label: string): { name: string; icon: LucideIcon } {
  const [, own, kind] = /^(.+) \(([A-Za-z]+)\)$/.exec(label) ?? [], icon = kind !== undefined && Object.hasOwn(KINDS, kind) ? KINDS[kind] : undefined;
  return own !== undefined && icon ? { name: `${own} · ${kind}`, icon } : { name: label, icon: icon ?? Laptop };
}
function deviceLine(d: PairedDevice, watching: boolean, now: number): string {
  if (d.connection && !watching) return [dw.devices.routes[d.connection.route] ?? d.connection.route, d.connection.rtt_ms === null ? null : `${Math.round(d.connection.rtt_ms)} ms`].filter(Boolean).join(" · ");
  const when = d.last_seen_at === null ? dw.devices.never : d.through_account ? new Date(d.last_seen_at).toLocaleDateString(language, { timeZone: "UTC" }) : since(Date.parse(d.last_seen_at), now);
  if (d.through_account && !watching) return d.last_seen_at === null ? dw.devices.notConnected : dw.devices.notConnectedUsed(when);
  if (d.via_relay && !watching && (d.last_seen_at === null || now - Date.parse(d.last_seen_at) >= 120_000)) return dw.devices.offlineSeen(when);
  return when;
}

interface Renaming { id: string; label: string; busy: boolean; error: string | null }
/** The name that was being typed for a device as the settings were closed. */
let typed: Renaming | null = null;

/** Settings → PCs & devices (this PC with its ways in, the devices it lets in, and the PCs it reaches). */
interface AccountOf { kind: "loading" | "ok" | "error" | "watches"; data?: AccountStatus; error?: string }
/** A part of the strip under the PC's name: what it is, and how it stands. */
const Cell = ({ icon, label, value, title, look = "", children }: { icon: ReactNode; label: string; value: ReactNode; title?: string | undefined; look?: string; children?: ReactNode }) => (
  <div className={`flex min-w-0 items-center gap-2 px-3 py-2 ${look}`}>
    <div className="min-w-0 flex-1"><p className="flex items-center gap-1.5 text-xs text-dim">{icon}{label}</p><p className="text-sm font-medium text-strong wrap-anywhere" title={title}>{value}</p></div>
    {children}
  </div>
);
const CELL = "min-w-0 rounded-md bg-frame", Dot = ({ look }: { look: string }) => <span className={`size-1.75 flex-none rounded-full ${look}`} aria-hidden="true" />;
const LINK = "inline-flex min-h-6.5 flex-none items-center gap-0.5 text-xs font-medium text-accent hover:underline touch:min-h-11";
/** The account's part as it looks then. */
function accountLook({ kind, data, error }: AccountOf, anew: () => void): ReactNode {
  const by = data?.account ? data.account_provider : undefined, needs = data?.account && (data.pc_add_required || data.account_gone || data.waiting_for_add);
  const cell = (value: string, more?: ReactNode, title?: string): ReactNode => <Cell icon={<ProviderIcon of={by} size={13} />} label={dw.account.title} value={needs ? <span className="text-notice">{value}</span> : value} title={title}>{more}</Cell>;
  const leads = (name: string, text: string): ReactNode => <a {...use("devices_account")} className={LINK} href={ACCOUNT} aria-label={name}>{text}<ChevronRight size={13} aria-hidden="true" /></a>;
  if (kind === "loading") return cell("…");
  if (kind === "watches") return cell(dw.account.viewOnly, undefined, dw.account.watchNote);
  if (kind === "error") return <div role="alert" className="flex min-w-0 items-center gap-2 px-3 py-2"><p className="min-w-0 flex-1 text-xs text-blocked wrap-anywhere">{error ?? dw.account.loadFailed}</p><button type="button" {...use("trouble_again")} className={SMALL} aria-label={dw.github.retry} title={dw.github.retry} onClick={anew}><RotateCw size={14} aria-hidden="true" /></button></div>;
  if (!data?.account) return cell(dw.account.signedOut, leads(dw.account.signIn, dw.account.short));
  return cell(needs ? dw.account.attention : by ? dw.account.providers[by] ?? by : dw.account.signedIn, leads(dw.account.manage, dw.account.manageShort));
}
const ANY = "0".repeat(12);
const LOOKS: readonly AccountOf[] = [{ kind: "loading" }, { kind: "watches" }, { kind: "error" }, { kind: "ok", data: { account: null } }, { kind: "ok", data: { account: ANY } }, { kind: "ok", data: { account: ANY, account_provider: "github", account_gone: true } },
  ...Object.keys(dw.account.providers).map((by): AccountOf => ({ kind: "ok", data: { account: ANY, account_provider: by } }))];
/** It takes the room of its highest look from the first on, in any language and size of letters: what stands below is not to move from under a finger. A PC may give a longer reason, which is scrolled within that. */
function AccountCell({ account, anew }: { account: AccountOf; anew: () => void }) {
  if (useContext(Sought).length > 0) return accountLook(account, anew);
  return <div className="relative grid h-full grid-cols-1" data-account-row="">
    <div className="absolute inset-0 flex flex-col overflow-y-auto"><div className="my-auto">{accountLook(account, anew)}</div></div>
    {LOOKS.map((look, i) => <div key={i} className="pointer-events-none invisible col-start-1 row-start-1" aria-hidden="true">{accountLook(look, anew)}</div>)}
  </div>;
}

/** A device or a PC in its list: its sign, its name with what tells of it, and at its end what is done with it. */
function Item({ icon: Icon, name, badges, note, quiet = false, children }: { icon: LucideIcon; name: string; badges?: ReactNode; note: ReactNode; quiet?: boolean; children?: ReactNode }) {
  const words = useContext(Sought);
  if (words.length > 0 && !says(words, name, badges, note)) return null;
  return <div data-row="" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-2.5 pr-2.5 pl-4">
    <div className="flex min-w-0 flex-1 basis-40 items-center gap-3">
      <span className="grid size-9 flex-none place-items-center rounded-md bg-key text-dim" aria-hidden="true"><Icon size={17} /></span>
      <div className="flex min-w-0 flex-col gap-0.5"><p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium sheet:text-base"><span className={`min-w-0 wrap-anywhere ${quiet ? "text-dim" : "text-strong"}`}>{name}</span>{badges}</p><div className="text-xs text-dim tabular-nums wrap-anywhere sheet:text-sm">{note}</div></div>
    </div>
    {children && <div className="ml-auto flex flex-none items-center gap-1">{children}</div>}
  </div>;
}
const Acts = ({ name, head, choices }: { name: string; head?: string; choices: readonly Choice[] }) => <More label={dw.devices.actionsFor(name)} head={head && <span className="font-sans whitespace-normal">{head}</span>} choices={choices} trigger={<Ellipsis size={16} aria-hidden="true" />} look={SMALL} />;
const WAYS: Readonly<Record<string, string>> = { hc: "herdr-core", ssh: "SSH", address: dw.devices.address };

export function DevicesSettings({ pcs, watchOnly, ofAccount, load, children }: { pcs: readonly PcView[]; watchOnly: boolean; /** The page of the account alone. */ ofAccount: boolean; /** the rows of this device, which the settings keep */ load?: ReactNode; children?: ReactNode }) {
  const own = ownOf(pcs), ownLive = own.connection === "live";
  const allPcs = pcs.filter((pc) => !pc.twin), others = allPcs.filter((pc) => pc.id !== null), now = useNow(15_000);
  const [health, setHealth] = useState<BridgeHealth | null>(null), [healthFailed, setHealthFailed] = useState(false);
  const [account, setAccount] = useState<AccountOf>({ kind: "loading" });
  /** Whether this device may do more than watch: as the PC has said since the page was opened, or the last time where it is off. */
  const [heard, setHeard] = useState<string | null>(null), isKnown = heard === own.address || (!own.brief && (own.connection === "off" || own.connection === "lost") && own.seen !== null);
  useEffect(() => { if (own.connection === "live") setHeard(own.address); }, [own.connection, own.address]);
  // whoever may only watch is told nothing of the account, and where the PC is away nobody may be
  useStands(ofAccount && (watchOnly || (own.connection !== "live" && own.connection !== "connecting")));
  const [devices, setDevices] = useState<PairedDevice[] | null>(null), [revokeAllLocal, setRevokeAllLocal] = useState(false);
  const [devError, setDevError] = useState<string | null>(null), [checking, setChecking] = useState(false), [pairedNote, setPairedNote] = useState<string | null>(null), [pairingSelf, setPairingSelf] = useState(false);
  const [renamingDev, setRenamingDev] = useState<Renaming | null>(() => typed);
  // an alert that is tapped closes the settings: whoever comes back finds the name as they left it
  useEffect(() => { typed = renamingDev && { ...renamingDev, busy: false }; }, [renamingDev]);
  const [renamingPc, setRenamingPc] = useState<PcView | null>(null), [pcBusy, setPcBusy] = useState<string | null>(null), [pcError, setPcError] = useState<Retryable | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null), [connectOpen, setConnectOpen] = useState<Opening | null>(null);
  const [revokedAllNote, setRevokedAllNote] = useState(false), [signedOutNote, setSignedOutNote] = useState(false);
  const [audit, setAudit] = useState<AuditInfo | null | undefined>(undefined), [relay, setRelay] = useState<RelayStatus | null>();
  const [relayBusy, setRelayBusy] = useState(false), [relayError, setRelayError] = useState<Retryable | null>(null);
  const hidden = useSyncExternalStore(onHidden, () => settings.hiddenPcs), [relayUsages, setRelayUsages] = useState<Readonly<Record<string, RelayUsage>>>({});
  const knownIds = useRef<Set<string> | null>(null), [out, setOut] = useState(false);
  const [access, setAccess] = useAccess(own.address, false, ownLive), [copied, setCopied] = useState(false), [addresses, setAddresses] = useState<Readonly<Record<string, string>>>({});

  /** This browser is let in no more: nothing of before stays here, and the page goes where today's does, to the sign-in. */
  const leave = useCallback(() => { setOut(true); letOut(); }, []);
  /** Whether this browser is still let in; null where the PC did not say. Where nobody `pressed` to end it, the line to the PC is what shuts the door: something before the PC may let that through alone. */
  const loadHealth = useCallback(async (pressed = false): Promise<boolean | null> => {
    if (!ownLive) return null;
    const untold = (): null => { setRelay((c) => c ?? null); setHealthFailed(true); return null; };
    setHealthFailed(false);
    try {
      const r = await fetch(`${own.address}/api/health?scope=bridge`, { cache: "no-store" });
      if (!r.ok) return untold();
      const h = await r.json() as BridgeHealth;
      if (h.auth?.required && !h.auth.authenticated) { if (pressed) leave(); return false; }
      setHealth(h); setHealthFailed(false); setRelay((c) => h.relay ?? c ?? null);
      return true;
    } catch { return untold(); }
  }, [own.address, ownLive, leave]);

  const accountAsks = useRef(0);
  const loadAccount = useCallback(async () => {
    // the settings may stand open while another PC becomes the one shown: only the last that was asked is heard
    const which = ++accountAsks.current, tell = (now: AccountOf): void => { if (which === accountAsks.current) setAccount(now); };
    if (!ownLive || watchOnly) { tell({ kind: "ok", data: { account: null } }); return; }
    tell({ kind: "loading" });
    try {
      const r = await fetch(`${own.address}/api/account/status`, { cache: "no-store" });
      if (r.ok) return tell({ kind: "ok", data: await r.json() as AccountStatus });
      const err = await readError(r, dw.account.loadFailed);
      tell({ kind: "error", error: err.code === "read_only" ? dw.account.watchNote : err.message });
    } catch { tell({ kind: "error", error: dw.account.loadFailed }); }
  }, [own.address, ownLive, watchOnly]);

  /** How often the devices were asked for, and which of those answers stands here: a check may take longer than what is asked after it. */
  const asked = useRef({ begun: 0, shown: 0 });
  const loadDevices = useCallback(async (check = false): Promise<PairedDevice[] | null> => {
    if (!ownLive) return null;
    const which = ++asked.current.begun, isOld = (): boolean => which < asked.current.shown;
    /** Tells it, and nothing from before it takes its place, but where there is no list yet any is better. A check was pressed for, and tells it in any case. */
    const failed = (message: string): null => {
      if (!check && isOld()) return null;
      if (knownIds.current !== null) asked.current.shown = Math.max(asked.current.shown, which);
      setDevError(message); setDevices((c) => c ?? []);
      return null;
    };
    if (check) setChecking(true);
    try {
      const r = await fetch(`${own.address}/api/devices${check ? "?check=1" : ""}`, { cache: "no-store" });
      if (!r.ok) { if (r.status === 401) void loadHealth(); return failed((await readError(r, dw.devices.loadFailed)).message); }
      const body = await r.json() as { devices?: PairedDevice[]; revoke_all?: string }, list = Array.isArray(body.devices) ? body.devices : [];
      // the PC reads its list only once a check is over, and it may still be older than what came since: nobody can tell, so it is asked again
      if (isOld()) return check ? await loadDevices() : list;
      asked.current.shown = which;
      if (knownIds.current !== null) { const fresh = list.find((d) => !d.through_account && !knownIds.current!.has(d.id)); if (fresh) { setPairedNote(dw.devices.pairedNotice(deviceOf(fresh.label).name)); setRevokedAllNote(false); } }
      knownIds.current = new Set(list.map((d) => d.id));
      setDevices(list); setRevokeAllLocal(body.revoke_all === "local_only"); setDevError(null); return list;
    } catch { return failed(dw.devices.loadFailed); }
    finally { if (check) setChecking(false); }
  }, [own.address, ownLive, loadHealth]);
  /** After what may have ended this browser's own way in. `ends`: it has, where the PC does not say otherwise. */
  const lookAgain = async (ends: boolean): Promise<void> => {
    const isIn = await loadHealth(true);
    if (isIn) { void loadAccount(); await loadDevices(); } else if (isIn === null && ends) leave();
  };

  useEffect(() => { void loadHealth(); void loadAccount(); void loadDevices(); }, [loadHealth, loadAccount, loadDevices]);
  // what was open to change something goes, and a code in it with it. To sign out is for whoever watches as well
  useEffect(() => { if (watchOnly) { setConnectOpen(null); setRenamingDev(null); setRenamingPc(null); setPcError(null); setRelayError(null); setConfirm((c) => c?.kind === "signOut" ? c : null); } }, [watchOnly]);
  const connect = useCallback((what: Opening) => { setPairedNote(null); setConnectOpen(what); }, []);
  /** The PC answers before its relay is there, and one that is lost comes back by itself. */
  const asksRelay = !ownLive || !relay || relay.blocked !== null ? 0 : relay.phase === "connecting" ? 1500 : relay.phase === "error" ? 5000 : 0;
  useEffect(() => {
    if (!asksRelay) return;
    let live = true;
    const timer = setInterval(() => { if (!document.hidden) void fetch(`${own.address}/api/relay`, { cache: "no-store" }).then(async (r) => { if (r.ok) { const told = await r.json() as RelayStatus; if (live) setRelay(told); } }).catch(() => {}); }, asksRelay);
    return () => { live = false; clearInterval(timer); };
  }, [own.address, asksRelay]);
  useEffect(() => {
    if (!ownLive) return;
    let live = true;
    void fetch(`${own.address}/api/audit`, { cache: "no-store" }).then(async (r) => {
      if (!live) return;
      if (!r.ok) return setAudit(null);
      const b = await r.json() as AuditInfo; setAudit(typeof b.path === "string" ? b : null);
    }, () => { if (live) setAudit(null); });
    return () => { live = false; };
  }, [own.address, ownLive]);

  const livePcKeys = allPcs.filter((p) => p.connection === "live").map((p) => `${p.id ?? "local"}:${p.address}`).join("|");
  useEffect(() => {
    let live = true;
    void Promise.all(allPcs.filter((p) => p.connection === "live").map(async (pc) => {
      try {
        const r = await fetch(pcApi(pc, "relay/usage"), { cache: "no-store" });
        if (!r.ok) return null;
        const u = await r.json() as RelayUsage;
        return (u.session?.sent ?? 0) + (u.session?.received ?? 0) + (u.today?.sent ?? 0) + (u.today?.received ?? 0) + (u.last_7_days?.sent ?? 0) + (u.last_7_days?.received ?? 0) > 0 ? [pc.id ?? "local", u] as const : null;
      } catch { return null; }
    })).then((entries) => { if (live) setRelayUsages(Object.fromEntries(entries.filter((e): e is readonly [string, RelayUsage] => e !== null))); });
    return () => { live = false; };
  }, [livePcKeys]);

  // by which way a PC that was added by its address is reached, its address tells
  const otherIds = others.map(({ id }) => id).join(" ");
  useEffect(() => {
    if (!otherIds) { setAddresses({}); return; }
    if (!ownLive) return;
    let live = true;
    void fetch("/api/machines", { cache: "no-store" }).then(async (r) => { if (!r.ok) return; const { machines = [] } = await r.json() as { machines?: { id: string; address?: string }[] }; if (live) setAddresses(Object.fromEntries(machines.flatMap(({ id, address }) => address ? [[id, address]] : []))); }).catch(() => {});
    return () => { live = false; };
  }, [ownLive, otherIds]);

  const [damaged, setDamaged] = useState<string | null>(null);
  useEffect(() => {
    if (!ownLive || watchOnly) return;
    let live = true;
    void fetch(`${own.address}/api/machines/settings`, { cache: "no-store" }).then(async (r) => { const told = r.ok ? await r.json() as DamagedLists : {}; if (live) setDamaged(damagedText(told)); }).catch(() => {});
    return () => { live = false; };
  }, [own.address, ownLive, watchOnly]);

  const saveDeviceName = async (): Promise<void> => {
    if (watchOnly || !renamingDev || renamingDev.busy || !renamingDev.label.trim()) return;
    setRenamingDev({ ...renamingDev, busy: true, error: null });
    try {
      const r = await fetch(`${own.address}/api/devices/${encodeURIComponent(renamingDev.id)}`, { method: "PATCH", headers: MUTATE_HEADERS, body: JSON.stringify({ label: renamingDev.label.trim() }) });
      if (!r.ok) return setRenamingDev((c) => c ? { ...c, busy: false, error: dw.devices.renameFailed } : null);
      setRenamingDev(null); await loadDevices();
    } catch { setRenamingDev((c) => c ? { ...c, busy: false, error: dw.devices.renameFailed } : null); }
  };

  /** Why it is not, or null once it is. */
  const pairThisBrowser = async (): Promise<string | null> => {
    if (watchOnly || pairingSelf) return t.notDone;
    setPairingSelf(true); setDevError(null);
    let unused: string | null = null;
    const failed = (message: string): string => { setDevError(message); return message; };
    try {
      const start = await fetch(`${own.address}/api/devices/pair/start`, { method: "POST", headers: MUTATE_HEADERS, body: "{}" });
      if (!start.ok) return failed(await whyNot(start, dw.devices.pairSelfFailed));
      const { code } = await start.json() as PairingCode;
      unused = code;
      const pair = await fetch(`${own.address}/api/devices/pair`, { method: "POST", headers: MUTATE_HEADERS, body: JSON.stringify({ code, label: navigator.userAgent.includes("Mobile") ? "Phone" : "Browser" }) });
      if (!pair.ok) return failed((await readError(pair, dw.devices.pairSelfFailed)).message);
      unused = null;
      if (!(await loadDevices())?.some((d) => d.current)) return failed(dw.devices.pairSelfFailed);
      void loadHealth();
      return null;
    } catch { return failed(dw.devices.pairSelfFailed); } finally {
      // nobody ever saw it
      if (unused) void endAtPc(own.address, { code: unused }).catch(() => {});
      setPairingSelf(false);
    }
  };

  const mutatePc = async (pc: PcView, method: "PATCH" | "DELETE", body?: object, storeError = false): Promise<string | null> => {
    if (watchOnly) return t.onlyWatches;
    setPcBusy(pc.id);
    try {
      const r = await fetch(`/api/machines/${encodeURIComponent(pc.id!)}`, { method, headers: MACHINE_HEADERS, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (r.ok) { setPcError(null); return null; }
      const msg = (await readError(r, dw.devices.pcChangeFailed)).message;
      if (storeError) setPcError({ message: msg, retry: () => void mutatePc(pc, method, body, true) });
      return msg;
    } catch {
      if (storeError) setPcError({ message: dw.devices.pcChangeFailed, retry: () => void mutatePc(pc, method, body, true) });
      return dw.devices.pcChangeFailed;
    } finally { setPcBusy(null); }
  };

  const relayAction = async (path: "start" | "stop" | "direct" | "reset-identity", body?: object, storeError = true): Promise<string | null> => {
    if (watchOnly) return t.onlyWatches;
    setRelayBusy(true);
    try {
      const r = await fetch(`${own.address}/api/relay/${path}`, { method: "POST", headers: UPDATE_HEADERS, ...(body ? { body: JSON.stringify(body) } : {}) });
      const data = await r.json().catch(() => null) as RelayStatus | { error?: { code?: string; message?: string } } | null;
      if (data && typeof data === "object" && "phase" in data) { setRelay(data); if (r.ok) { setRelayError(null); return null; } }
      const why = data?.error, msg = typeof why === "string" ? why : why?.code === "machine_profile" ? dw.devices.machineProfile : why?.message ?? t.notDone;
      if (!r.ok && storeError) setRelayError({ message: msg, retry: () => void relayAction(path, body, true) });
      return r.ok ? null : msg;
    } catch {
      if (storeError) setRelayError({ message: t.maybeDone, retry: () => void relayAction(path, body, true) });
      return t.maybeDone;
    } finally { setRelayBusy(false); }
  };

  const runConfirm = async (): Promise<void> => {
    if (!confirm || confirm.busy || (watchOnly && confirm.kind !== "signOut")) return;
    if (confirm.kind === "device" && confirm.blocked) return setConfirm(null);
    setConfirm({ ...confirm, busy: true, error: null });
    const fail = (error: string) => setConfirm((c) => c ? { ...c, busy: false, error } : null);
    try {
      if (confirm.kind === "device") {
        const r = await fetch(`${own.address}/api/devices/${encodeURIComponent(confirm.device.id)}`, { method: "DELETE", headers: MUTATE_HEADERS, body: "{}" });
        if (!r.ok) { const e = await readError(r, dw.devices.removeFailed(deviceOf(confirm.device.label).name)); return fail(e.code === "older_device" ? dw.devices.cannotRemoveOlder : e.code === "local_required" ? dw.devices.cannotRemoveLocal : e.code === "read_only" ? dw.devices.cannotRemoveWatch : dw.devices.removeFailed(deviceOf(confirm.device.label).name)); }
        setConfirm(null); await (confirm.device.current ? lookAgain(true) : loadDevices());
      } else if (confirm.kind === "pc") {
        const err = await mutatePc(confirm.pc, "DELETE");
        if (err) return fail(err);
        removed.add(confirm.pc.address); setConfirm(null);
      } else if (confirm.kind === "revokeAll") {
        const r = await fetch(`${own.address}/api/devices/revoke-all`, { method: "POST", headers: MUTATE_HEADERS, body: "{}" });
        if (!r.ok) return fail(dw.devices.revokeAllFailed);
        setConfirm(null); setRevokedAllNote(true); setPairedNote(null); knownIds.current = new Set(); setDevices([]);
        // nothing that was asked for before tells who is let in now
        asked.current.shown = ++asked.current.begun;
        await lookAgain(auth?.via === "device" || auth?.via === "relay");
      } else if (confirm.kind === "signOut") {
        const r = await without(() => fetch(`${own.address}/api/auth`, { method: "DELETE" }));
        if (!r.ok) { void stayOn().catch(() => {}); return fail((await readError(r, dw.devices.signOutFailed)).message); }
        setConfirm(null); setSignedOutNote(true); await lookAgain(true);
      } else if (confirm.kind === "relayOn") {
        // whoever is let in only while the gate stands open would shut themselves out
        const err = auth?.via === "open" ? await pairThisBrowser() : null, why = err ?? await relayAction("start", undefined, false);
        void loadHealth();
        if (why) return fail(why);
        setConfirm(null);
      } else {
        const err = await relayAction("reset-identity", undefined, false);
        if (err) return fail(err);
        // with the old name go the devices that came by it, and the account of the PC
        setConfirm(null); await lookAgain(devices?.some((one) => one.current && one.via_relay) ?? false);
      }
    } catch {
      fail(t.maybeDone);
      // the answer may have been lost after it was done
      if (await loadHealth(true)) void (confirm.kind === "signOut" ? stayOn().catch(() => {}) : loadDevices());
    }
  };

  const toggleSidebarPc = (pc: PcView, show: boolean): void => {
    const key = pc.id ?? "local", allIds = allPcs.map((p) => p.id ?? "local");
    const valid = hidden.filter((id) => allIds.includes(id)), cur = valid.length >= allIds.length ? [] : valid;
    const next = show ? cur.filter((id) => id !== key) : [...new Set([...cur, key])];
    if (allIds.filter((id) => !next.includes(id)).length === 0) return;
    hideOnly(next);
    if (!show && pc.id !== null) {
      if (recall(LAST)?.startsWith(`${pc.address}/`)) remember(LAST, null);
      // these settings lie over it
      if (drawn().startsWith(`${HOME}${pc.address}/`)) go(`${HOME}/`, true);
    }
  };

  const onPaired = useCallback(() => void loadDevices(), [loadDevices]);
  const auth = health?.auth ?? null, openGate = auth?.via === "open", relayDirect = health !== null && auth?.via !== "relay";
  const closesGate = health?.security?.pairing_gate === "open" && !health.security.token_configured;
  const canCheck = !watchOnly && ownLive && (devices?.some((d) => d.via_relay) ?? false);
  const shownSidebarCount = allPcs.filter((p) => !hidden.includes(p.id ?? "local")).length || allPcs.length;
  const ownRuntime = [pcOf(own)?.runtime === "herdr-core" ? "herdr-core" : pcOf(own)?.runtime ? "herdr TUI" : null, pcOf(own)?.version].filter(Boolean).join(" ");
  const usageEntries = allPcs.map((pc) => [pc, relayUsages[pc.id ?? "local"]] as const).filter((e): e is readonly [PcView, RelayUsage] => e[1] !== undefined);
  const acc = account.data, address = phoneAddress(access), week = usageEntries.reduce((sum, [, u]) => sum + u.last_7_days.sent + u.last_7_days.received, 0);
  const relayNow = relay ? relay.blocked !== null ? dw.devices.relayBlocked : { off: dw.devices.off, connecting: dw.devices.relayConnecting, online: dw.devices.on, error: dw.devices.relayFailed }[relay.phase] : relay === null ? "—" : "…";
  /** What the relay needs somebody for; that it is on or off its part of the strip says. */
  const relaySays = relay && !watchOnly && (relay.phase === "error" || relay.blocked === "identity_unreadable" || (relay.phase === "online" && relay.blocked === null && relayText(relay) !== dw.devices.relayOnline(relay.sessions))) ? relayText(relay) : null;
  const setRelayOn = (on: boolean): void => { if (on && closesGate) setConfirm({ kind: "relayOn", busy: false, error: null }); else void relayAction(on ? "start" : "stop"); };
  const wayOf = (pc: PcView): string | undefined => isRelayed(pc.address) ? dw.devices.relay : pc.way === "address" && /\.ts\.net$/.test(hostOf(addresses[pc.id!])) ? "Tailscale" : pc.way && (WAYS[pc.way] ?? pc.way);
  const askRemoval = (d: PairedDevice): void => { const blocked = d.remote_revoke !== undefined && d.remote_revoke !== "allowed"; setConfirm({ kind: "device", device: d, blocked, busy: false, error: blocked ? (d.remote_revoke === "older" ? dw.devices.cannotRemoveOlder : d.remote_revoke === "unorderable" ? dw.devices.cannotRemoveLocal : dw.devices.cannotRemoveWatch) : null }); };
  const confirmDialog = confirm === null ? null : confirm.kind === "device" && confirm.blocked
    ? { title: dw.devices.cannotRemove(deviceOf(confirm.device.label).name), text: confirm.error ?? dw.devices.cannotRemoveLocal, yes: undefined, said: null }
    : confirm.kind === "device" ? { title: dw.devices.removeDeviceTitle(deviceOf(confirm.device.label).name), text: confirm.device.through_account ? dw.devices.removeAccountDeviceBody : dw.devices.removeDeviceBody, yes: dw.devices.removeDeviceConfirm, said: confirm.error }
    : confirm.kind === "pc" ? { title: dw.devices.removePcTitle(confirm.pc.name), text: dw.devices.removePcBody, yes: dw.devices.removePc, said: confirm.error }
    : confirm.kind === "revokeAll" ? { title: dw.devices.revokeAllTitle, text: dw.devices.revokeAllBody, yes: dw.devices.revokeAllBtn, said: confirm.error }
    : confirm.kind === "relayOn" ? { title: dw.devices.reach, text: dw.devices.relayClosesGate, yes: dw.devices.turnOn, said: confirm.error }
    : confirm.kind === "signOut" ? { title: dw.devices.signOutTitle, text: dw.devices.signOutBody, yes: dw.devices.signOutBtn, said: confirm.error }
    : { title: dw.devices.relayResetTitle, text: dw.devices.relayResetBody, yes: dw.devices.relayResetBtn, said: confirm.error };

  if (out) return <p role="status" className="px-4 py-3 text-sm text-dim">{dw.devices.signOutDone}</p>;
  if (ofAccount) return <>
    <Unreached pc={own} gone={dw.devices.awayPc} itself={t.host} />
    {watchOnly || !isKnown ? <Card title={dw.account.title}><Row label={dw.account.title} note={watchOnly ? dw.account.watchNote : dw.devices.loading} /></Card>
      : <AccountCard inAccount={ownLive && account.kind === "ok" ? acc?.account ?? null : undefined} changed={() => void loadAccount()}>
        {account.kind === "error" ? <AlertBox message={account.error ?? dw.account.loadFailed} retryLabel={dw.github.retry} onRetry={() => void loadAccount()} />
          : (acc?.pc_add_required || acc?.account_gone || acc?.waiting_for_add) && <Row label={dw.devices.thisPc} note={acc.pc_add_required ? dw.account.addRequired : acc.account_gone ? dw.account.gone : dw.account.waiting} />}
      </AccountCard>}
  </>;
  return <>
    <Unreached pc={own} gone={dw.devices.awayPc} itself={t.host} />

    <Card group="devices">
      <Found text={[own.name || t.host, dw.devices.thisPc, ownRuntime, dw.devices.addConnection, dw.devices.connectWords]}>
        <div className="flex flex-wrap items-center gap-3 px-4 pt-4 pb-3">
          <div className="flex min-w-0 flex-1 basis-44 items-center gap-3">
            <span className="grid size-10 flex-none place-items-center rounded-md bg-accent-soft text-accent" aria-hidden="true"><Server size={20} /></span>
            <div className="min-w-0"><p className="flex flex-wrap items-center gap-x-2 text-base font-semibold text-strong"><span className="min-w-0 wrap-anywhere">{own.name || t.host}</span><Badge tone="accent">{dw.devices.thisPc}</Badge></p>{ownRuntime && <p className="font-mono text-xs text-dim">{ownRuntime}</p>}</div>
          </div>
          {!watchOnly && <button type="button" {...use("devices_connect")} className={BTN_PRIMARY} disabled={!ownLive} onClick={() => connect("device")}><Plus size={15} aria-hidden="true" />{dw.devices.addConnection}</button>}
        </div>
        {watchOnly && <p className="px-4 pb-3 text-xs text-dim">{dw.devices.onPc}</p>}
      </Found>
      <Found text={[dw.devices.relay, dw.devices.relaySwitch, relayNow, "Tailscale", dw.devices.address, dw.account.title, dw.account.signIn, dw.account.manage]}>
        <div className="p-2.5"><div className="flex flex-wrap gap-1.5 rounded-lg bg-well p-1.5">
          <div className={`${CELL} flex-1 basis-40`}><Cell look="h-full" icon={<Dot look={relay?.blocked ? "bg-notice" : relay?.phase === "online" ? "bg-done" : relay?.phase === "error" ? "bg-blocked" : relay?.phase === "connecting" ? "bg-notice" : "border border-dim"} />} label={dw.devices.relay} value={relayNow}>
            {relay && !watchOnly && relayDirect && ownLive && relay.blocked === null && <Toggle label={dw.devices.relaySwitch} checked={relay.phase !== "off"} disabled={relayBusy} onChange={setRelayOn} />}
          </Cell></div>
          <div className={`${CELL} flex-[1.5] basis-48`}><Cell look="h-full" icon={<Dot look={address ? "bg-done" : "border border-dim"} />} label={address && !/\.ts\.net$/.test(hostOf(address)) ? dw.devices.address : "Tailscale"} title={address ?? undefined}
            value={address ? <span className="font-mono text-xs font-normal">{hostOf(address)}</span> : access === undefined && ownLive ? "…" : dw.devices.notSetUp}>
            {address ? <button type="button" {...use("devices_copy_address")} className={SMALL} aria-label={copied ? dw.devices.copied : dw.devices.copyAddress} title={copied ? dw.devices.copied : dw.devices.copyAddress} onClick={() => void copy(address).then(setCopied)}>{copied ? <Check size={14} className="text-done" aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}</button>
              : !watchOnly && ownLive && relayDirect && isStep(access) && <button type="button" {...use("devices_tailscale")} className={LINK} onClick={() => connect("tailscale")}>{dw.devices.setUp}<ChevronRight size={13} aria-hidden="true" /></button>}
          </Cell></div>
          <div className={`${CELL} flex-1 basis-40`}><AccountCell account={watchOnly ? { kind: "watches" } : account} anew={() => void loadAccount()} /></div>
        </div></div>
        {relaySays && <p role="status" className="px-4 pb-3 text-xs text-notice wrap-anywhere">{relaySays}</p>}
        {relayError && <AlertBox message={relayError.message} retryLabel={dw.github.retry} disabled={relayBusy} onRetry={relayError.retry} />}
      </Found>
    </Card>

    <Card title={dw.devices.devicesTitle} count={devices?.length} tools={canCheck && <button type="button" {...use("devices_check")} className={TOOL} disabled={checking} aria-busy={checking} aria-label={dw.devices.checkNow} title={checking ? dw.devices.checking : dw.devices.checkNow} onClick={() => void loadDevices(true)}><RefreshCw size={15} className={`text-dim ${checking ? "animate-spin" : ""}`} aria-hidden="true" /></button>}>
      {devError && <AlertBox message={devError} retryLabel={dw.github.retry} onRetry={() => void loadDevices()} />}
      {pairedNote && !connectOpen && <p role="status" className="px-4 py-2.5 text-xs text-done">{pairedNote}</p>}
      {openGate && !watchOnly && ownLive && <Row label={dw.devices.thisDeviceUnpaired} note={dw.devices.openGateNote}><button type="button" {...use("connect_pair_self")} className={BTN} disabled={pairingSelf} onClick={() => void pairThisBrowser()}>{pairingSelf ? dw.devices.pairingSelf : dw.devices.pairSelf}</button></Row>}
      {devices === null ? <p role="status" className="px-4 py-3 text-xs text-dim">{dw.devices.loading}</p>
        : devices.length === 0 ? (!openGate && <p className="px-4 py-3 text-xs text-dim">{dw.devices.none}</p>)
        : [...devices].sort((a, b) => Number(b.current) - Number(a.current)).map((d) => {
          const { name, icon } = deviceOf(d.label);
          return renamingDev?.id === d.id ? (
            <form key={d.id} className="flex flex-col gap-1.5 px-4 py-2.5" onSubmit={(e) => { e.preventDefault(); void saveDeviceName(); }}>
              <div className="flex items-center gap-1.5">
                <input className={`${INPUT} flex-1`} value={renamingDev.label} maxLength={48} autoFocus disabled={renamingDev.busy} aria-label={dw.devices.deviceName} onChange={(e) => setRenamingDev({ ...renamingDev, label: e.target.value, error: null })} />
                <button type="submit" {...use("devices_rename")} className={TOOL} disabled={renamingDev.busy || !renamingDev.label.trim()} aria-label={dw.devices.saveName}><Check size={16} aria-hidden="true" /></button>
                <button type="button" className={TOOL} disabled={renamingDev.busy} aria-label={t.cancel} onClick={() => setRenamingDev(null)}><X size={16} aria-hidden="true" /></button>
              </div>
              {renamingDev.error && <p role="alert" className="text-xs text-blocked">{renamingDev.error}</p>}
            </form>
          ) : (
            <Item key={d.id} icon={icon} name={name} badges={<>{d.current && <Badge tone="accent">{dw.devices.current}</Badge>}{d.through_account && <Badge>{dw.devices.throughAccount}</Badge>}</>}
              note={<><p className="flex items-center gap-1.5">{(d.current || d.connection) && !watchOnly && <Dot look="bg-done" />}<span className="min-w-0">{deviceLine(d, watchOnly, now)}</span></p>{d.not_me_waiting && <p className="text-blocked">{dw.devices.notMe}</p>}</>}>
              {!watchOnly && ownLive && <Acts name={name} choices={[
                { icon: Pencil, label: dw.devices.renamePc, uses: "devices_rename", act: () => setRenamingDev({ id: d.id, label: d.label, busy: false, error: null }) },
                { icon: Trash2, label: dw.devices.removeDeviceConfirm, uses: "devices_remove", ends: true, part: "", act: () => askRemoval(d) },
              ]} />}
            </Item>
          );
        })}
    </Card>

    {(others.length > 0 || !watchOnly) && <Card title={dw.devices.othersTitle} count={others.length} tools={!watchOnly && <button type="button" {...use("devices_add_pc")} className="inline-flex min-h-8.5 items-center gap-1 rounded-md px-2 text-sm font-medium text-accent hover:bg-hover disabled:opacity-50 touch:min-h-11" disabled={!ownLive} onClick={() => connect("pc")}><Plus size={15} aria-hidden="true" />{dw.devices.add}</button>}>
      {pcError && <AlertBox message={pcError.message} retryLabel={dw.github.retry} disabled={pcBusy !== null} onRetry={pcError.retry} />}
      {damaged && !watchOnly && <p role="status" className="px-4 py-2.5 text-xs text-notice wrap-anywhere">{damaged}</p>}
      {others.length === 0 && <p className="px-4 py-3 text-xs text-dim">{dw.devices.noOthers}</p>}
      {others.map((pc) => {
        const live = isOn(pc) && !pc.cut, /* one that has a command waits for a person, and not for the next try */ tried = !live && !pc.cut && !pc.command && ["connecting", "lost", "off"].includes(pc.connection), away = isAway(pcs, pc), kept = !isReached(pc.address) && pc.way !== "hc" && !watchOnly && ownLive, way = wayOf(pc), busy = pcBusy === pc.id;
        const rt = live && pcOf(pc)?.runtime ? [pcOf(pc)?.runtime === "herdr-core" ? "herdr-core" : "herdr TUI", pcOf(pc)?.version].filter(Boolean).join(" ") : null, shown = !hidden.includes(pc.id!) || shownSidebarCount <= 0, last = shown && shownSidebarCount <= 1;
        return (
          <Item key={pc.address} icon={pc.way === "ssh" ? SquareTerminal : Laptop} name={pc.name} quiet={away} badges={way && <Badge>{way}</Badge>}
            note={<><p className="flex items-center gap-1.5">{tried ? <LoaderCircle size={11} className="flex-none animate-spin text-accent" aria-hidden="true" /> : <Dot look={live ? "bg-done" : "border border-dim"} />}<span className="min-w-0">{[pc.cut ? dw.devices.disconnected : tried && pc.connection !== "connecting" ? dw.devices.reconnecting : t.connection[live ? "live" : pc.connection], rt].filter(Boolean).join(" · ")}</span></p>
              {!live && !pc.cut && pc.way === "ssh" && pc.why && <div className="flex flex-col items-start gap-2 pt-1.5"><SshTrouble why={pc.why} command={pc.command} />{kept && <button type="button" {...use("devices_reconnect")} className={BTN} disabled={busy} onClick={() => void mutatePc(pc, "PATCH", { enabled: true }, true)}><RefreshCw size={14} aria-hidden="true" />{ssh.again}</button>}</div>}</>}>
            {pc.cut && kept ? <button type="button" {...use("devices_reconnect")} className={BTN} disabled={busy} aria-label={`${dw.devices.reconnect} ${pc.name}`} onClick={() => void mutatePc(pc, "PATCH", { enabled: true }, true)}>{dw.devices.reconnect}</button>
              : <button type="button" {...use("devices_show_pc")} aria-pressed={shown} aria-label={dw.devices.showPcInSidebar(pc.name)} title={dw.devices.showPcInSidebar(pc.name)} disabled={last} onClick={() => toggleSidebarPc(pc, !shown)} className="inline-flex min-h-6.5 items-center justify-center gap-1 rounded-full bg-key px-2.5 sheet:bg-transparent touch:min-w-11 text-xs text-dim hover:text-strong disabled:opacity-60 touch:min-h-11">{shown ? <Eye size={13} className="flex-none text-accent" aria-hidden="true" /> : <EyeOff size={13} className="flex-none" aria-hidden="true" />}<span className={`sheet:hidden ${shown ? "" : "line-through"}`}>{dw.devices.sidebar}</span></button>}
            {kept ? <Acts name={pc.name} choices={[
              { icon: Pencil, label: dw.devices.renamePc, uses: "pc_rename", off: busy, act: () => setRenamingPc(pc) },
              ...pc.cut ? [] : [{ icon: Unplug, label: dw.devices.disconnect, uses: "pc_disconnect" as const, off: busy, act: () => void mutatePc(pc, "PATCH", { enabled: false }, true) }],
              { icon: Trash2, label: dw.devices.removePc, uses: "pc_remove", off: busy, ends: true, part: "", act: () => setConfirm({ kind: "pc", pc, busy: false, error: null }) },
            ]} /> : pc.way === "hc" && !watchOnly && <Acts name={pc.name} head={dw.devices.hcNote} choices={[{ icon: Pencil, label: dw.devices.renamePc, uses: null, off: true }, { icon: Trash2, label: dw.devices.removePc, uses: null, off: true }]} />}
          </Item>
        );
      })}
    </Card>}

    <Fold title={dw.devices.moreSettings} brief={[relay?.direct?.on && relay.phase !== "off" ? dw.devices.directShort : null, audit?.last_error?.code ? `${dw.devices.auditShort}: ${dw.devices.auditNotWriting}` : dw.devices.auditShort, week > 0 ? formatBytes(week) : null].filter(Boolean).join(" · ")}>
      <AwakeCard own={own} watchOnly={watchOnly} />
      {load}
      {allPcs.length >= 2 && (
        <Card group="sidebar-pcs" title={dw.devices.showInSidebar} note={dw.devices.showInSidebarNote}>
          {allPcs.map((pc) => {
            const shown = !hidden.includes(pc.id ?? "local") || shownSidebarCount <= 0;
            return <Row key={pc.address} label={pc.name || t.host} note={pc.id === null ? dw.devices.hostNote : undefined}><Toggle label={dw.devices.showPcInSidebar(pc.name || t.host)} checked={shown} disabled={shown && shownSidebarCount <= 1} onChange={(v) => toggleSidebarPc(pc, v)} /></Row>;
          })}
        </Card>
      )}

      <Card group="devices-more" title={dw.devices.devicesAndAccess}>
        {relay?.direct !== undefined && relay.phase !== "off" && <Row label={dw.devices.directConnection} note={relay.direct.on ? dw.devices.directOn : dw.devices.directOff}>{!watchOnly && relayDirect && ownLive && <Toggle label={dw.devices.directConnection} checked={relay.direct.on} disabled={relayBusy} onChange={(v) => void relayAction("direct", { on: v })} />}</Row>}
        {revokedAllNote && <p role="status" className="px-4 py-2 text-xs text-done">{dw.devices.revokeAllDone}</p>}
        {devices !== null && devices.some((d) => !d.through_account) && <Row label={dw.devices.revokeAll} note={revokeAllLocal ? dw.devices.revokeAllLocalOnly : dw.devices.revokeAllDesc}>{!watchOnly && !revokeAllLocal && ownLive && <button type="button" {...use("devices_revoke_all")} className={BTN} onClick={() => setConfirm({ kind: "revokeAll", busy: false, error: null })}>{dw.devices.revokeAllBtn}</button>}</Row>}
        {signedOutNote && <p role="status" className="px-4 py-2 text-xs text-done">{dw.devices.signOutDone}</p>}
        {canSignOut(auth) && !signedOutNote && ownLive && <Row label={dw.devices.signOutPc} note={dw.devices.signOutDesc}><button type="button" {...use("devices_sign_out")} className={BTN} onClick={() => setConfirm({ kind: "signOut", busy: false, error: null })}>{dw.devices.signOutPc}</button></Row>}
        <Row label={dw.devices.auditLabel} note={<>{dw.devices.auditDesc}{audit !== undefined && <span className="mt-1 block">{audit === null ? dw.devices.auditCli : <code className="font-mono wrap-anywhere">{audit.path}</code>}{audit?.last_error?.code ? ` ${dw.devices.auditFailed(audit.last_error.code)}` : ""}</span>}</>}><span className="text-xs text-dim">{audit?.last_error?.code ? dw.devices.auditNotWriting : dw.devices.auditAlwaysOn}</span></Row>
      </Card>

      {children}

      {relay && !watchOnly && relayDirect && ownLive && (
        <Card group="relay" title={dw.devices.relayTitle}>
          <Row label={dw.devices.relaySwitch} note={<>{relayText(relay)}{closesGate && relay.phase === "off" && relay.blocked === null && <span className="mt-1 block">{dw.devices.relayClosesGate}</span>}</>}></Row>
          {relay.blocked !== "serve_only" && <Row label={dw.devices.relayReset} note={dw.devices.relayResetDesc}><button type="button" {...use("devices_reset_relay")} className={BTN} disabled={relayBusy} onClick={() => setConfirm({ kind: "resetRelay", busy: false, error: null })}>{dw.devices.relayResetBtn}</button></Row>}
        </Card>
      )}

      {usageEntries.length > 0 && (
        <Card group="relay-usage" title={dw.devices.relayData} note={dw.devices.relayDataNote}>
          {usageEntries.map(([pc, u]) => (
            <div key={pc.address} className="px-4 py-3">
              <p className="mb-2 flex items-center gap-1.5 text-sm font-medium text-strong">{pc.name || t.host}{pc.id === null && <Badge tone="accent">{dw.devices.thisPc}</Badge>}</p>
              <table className="w-full border-collapse text-xs tabular-nums">
                <thead><tr className="border-b border-hair text-dim"><th className="pb-1 text-left font-normal" /><th className="pb-1 pl-3 text-right font-medium">{dw.devices.sent}</th><th className="pb-1 pl-3 text-right font-medium">{dw.devices.received}</th></tr></thead>
                <tbody className="divide-y divide-hair">
                  {([[dw.devices.sinceStart(lasted(u.session.seconds * 1000) ?? t.seconds(Math.max(0, Math.round(u.session.seconds)))), u.session], [dw.devices.today, u.today], [dw.devices.last7Days, u.last_7_days]] as const).map(([lbl, s]) => (
                    <tr key={lbl}><th scope="row" className="py-1.5 text-left font-normal text-dim">{lbl}</th><td className="py-1.5 pl-3 text-right text-text">{formatBytes(s.sent)}</td><td className="py-1.5 pl-3 text-right text-text">{formatBytes(s.received)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </Card>
      )}
    </Fold>

    {connectOpen && <ConnectDialog own={own} opening={connectOpen} added={Object.values(addresses)} asksHow={health !== null ? null : healthFailed ? "failed" : "loading"} retryHow={() => void loadHealth()} {...{ relay, relayDirect, openGate, closesGate, onPaired }} onAccess={setAccess} news={pairedNote} onlyRelay={health?.security?.bind_scope === "loopback" && health.security.observed_ingress === "direct"} pairSelf={pairThisBrowser}
      startRelay={async () => { const why = await relayAction("start", undefined, false); void loadHealth(); return why; }} onClose={() => setConnectOpen(null)} />}
    {renamingPc && <Rename title={dw.devices.renamePc} label={dw.devices.pcName} save={dw.devices.save} name={renamingPc.name} most={100} onName={(name) => void mutatePc(renamingPc, "PATCH", { name }, true)} onClose={() => setRenamingPc(null)} />}
    {confirmDialog && confirm && <Sure title={confirmDialog.title} text={confirmDialog.text} said={confirmDialog.said} yes={confirmDialog.yes} busy={confirm.busy} act={() => void runConfirm()} onClose={() => setConfirm(null)} />}
  </>;
}
