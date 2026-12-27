import { Check, Copy, ExternalLink, Laptop, LoaderCircle, Pencil, Plug, Plus, RefreshCw, Shield, Smartphone, Trash2, Unplug, UserRound, X } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import qrcode from "qrcode-generator";
import { stayOn, without } from "./alerts.ts";
import { copy } from "./copy.ts";
import { go, removed } from "./go.ts";
import { settingsLink, SMALL, TOOL, useNow } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { isAway, isOn, ownOf, pcOf } from "./pcs.ts";
import { LAST, recall, remember } from "./remember.ts";
import { Rename } from "./rename.tsx";
import { dw } from "./settings-devices-words.ts";
import { AlertBox, Badge, BTN, BTN_DANGER, BTN_PRIMARY, Card, Fold, formatBytes, formatCountdown, INPUT, pcApi, readError, Row, Toggle } from "./settings-parts.tsx";
import { hideOnly, onHidden, settings } from "./settings.ts";
import { Sure } from "./sure.tsx";
import { fetch, HOME, isReached, letOut, screenAt } from "./way.ts";
import { Window } from "./window.tsx";
import { language, lasted, since, t } from "./words.ts";

interface HealthAuth { required?: boolean; authenticated: boolean; via?: string; role?: "drive" | "watch"; bearer?: true; own_window?: true }
interface RelayStatus { phase: "off" | "connecting" | "online" | "error"; blocked: "serve_only" | "identity_unreadable" | null; error: string | null; sessions: number; direct?: { on: boolean } }
interface BridgeHealth { auth?: HealthAuth; security?: { token_configured: boolean; pairing_gate: string }; relay?: RelayStatus }
interface AccountStatus { account: string | null; account_provider?: string; pc_add_required?: boolean; account_gone?: boolean; waiting_for_add?: boolean }
interface PairedDevice {
  id: string; label: string; role: "drive" | "watch"; created_at: string; last_seen_at: string | null; current: boolean;
  via_relay?: true; through_account?: true; not_me_waiting?: true; remote_revoke?: "allowed" | "older" | "unorderable" | "read_only";
  connection?: { route: "lan" | "tailscale" | "relay"; rtt_ms: number | null };
}
interface PairingCode { code: string; expires_at: string; for_pc?: string }
interface RelayOffer { url: string; expires_at: string; pairing?: { id: string } }
interface AuditInfo { path: string; last_error?: { code?: string } | null }
interface RelayUsage { session: { sent: number; received: number; seconds: number }; today: { sent: number; received: number }; last_7_days: { sent: number; received: number } }
interface Retryable { message: string; retry: () => void }
type Confirm = { busy: boolean; error: string | null } & (
  | { kind: "device"; device: PairedDevice; blocked: boolean }
  | { kind: "pc"; pc: PcView }
  | { kind: "revokeAll" | "signOut" | "resetRelay" }
);

const MUTATE_HEADERS = { "content-type": "application/json", "x-herdr-machine": "1" };
const MACHINE_HEADERS = { "content-type": "application/json", "x-herdr-machine": "1", "x-herdr-update": "1" };
const UPDATE_HEADERS = { "content-type": "application/json", "x-herdr-update": "1" };
/** Why the PC did not, in its words. One that takes devices through its account alone gives no code to any page. */
const whyNot = async (r: Response, fallback: string): Promise<string> => { const { code, message } = await readError(r, fallback); return code === "machine_profile" ? dw.devices.machineProfile : message; };
/** What this window made and the PC still takes, by the name the PC knows it by: with that it ends this one alone, and never a newer one of another window. */
type Held = { code: string } | { id: string };
const endAtPc = (address: string, what: Held): Promise<Response> => fetch(`${address}/api/devices/pair/cancel`, { method: "POST", keepalive: true, headers: MUTATE_HEADERS, body: JSON.stringify(what) });
const canSignOut = (auth: HealthAuth | null): boolean => auth?.authenticated === true && (auth.via === "device" || (auth.via === "token" && auth.bearer !== true));
const isLoopback = (host: string): boolean => /^(?:localhost|127\.0\.0\.1|\[::1\]|::1)$/.test(host);

function kindOf(label: string): string | null {
  const m = / \(([A-Za-z]+)\)$/.exec(label)?.[1];
  return m === "iPhone" || m === "Android" ? dw.devices.kinds.phone : m === "iPad" ? dw.devices.kinds.tablet : m === "Mac" || m === "Windows" || m === "Linux" || m === "Chromebook" ? dw.devices.kinds.browser : null;
}
function deviceLine(d: PairedDevice, watching: boolean, now: number): string {
  if (d.connection && !watching) return dw.devices.connectedVia(dw.devices.routes[d.connection.route] ?? d.connection.route, d.connection.rtt_ms);
  const when = d.last_seen_at === null ? dw.devices.never : d.through_account ? new Date(d.last_seen_at).toLocaleDateString(language, { timeZone: "UTC" }) : since(Date.parse(d.last_seen_at), now);
  if (d.through_account && !watching) return d.last_seen_at === null ? dw.devices.notConnected : dw.devices.notConnectedUsed(when);
  if (d.via_relay && !watching && (d.last_seen_at === null || now - Date.parse(d.last_seen_at) >= 120_000)) return dw.devices.offlineSeen(when);
  return dw.devices.lastSeen(when);
}
function relayText(s: RelayStatus): string {
  if (s.blocked === "serve_only") return dw.devices.relayServeOnly;
  if (s.blocked === "identity_unreadable") return dw.devices.relayIdentityUnreadable;
  return s.phase === "off" ? dw.devices.relayOff : s.phase === "connecting" ? dw.devices.relayConnecting : s.phase === "online" ? dw.devices.relayOnline(s.sessions) : dw.devices.relayError(s.error ?? t.notDone);
}

/** Settings → PCs & devices (with Account card at top, matching today's SettingsDevicesPage order). */
export function DevicesSettings({ pcs, watchOnly, on, load, children }: { pcs: readonly PcView[]; watchOnly: boolean; on: boolean; /** the rows of this device, which the settings keep */ load?: ReactNode; children?: ReactNode }) {
  const own = ownOf(pcs), ownLive = own.connection === "live";
  const allPcs = pcs.filter((pc) => !pc.twin), others = allPcs.filter((pc) => pc.id !== null), now = useNow(15_000);
  const [health, setHealth] = useState<BridgeHealth | null>(null);
  const [account, setAccount] = useState<{ kind: "loading" | "ok" | "error"; data?: AccountStatus; error?: string }>({ kind: "loading" });
  const [devices, setDevices] = useState<PairedDevice[] | null>(null), [revokeAllLocal, setRevokeAllLocal] = useState(false);
  const [devError, setDevError] = useState<string | null>(null), [checking, setChecking] = useState(false), [pairedNote, setPairedNote] = useState<string | null>(null), [pairingSelf, setPairingSelf] = useState(false);
  const [renamingDev, setRenamingDev] = useState<{ id: string; label: string; busy: boolean; error: string | null } | null>(null);
  const [renamingPc, setRenamingPc] = useState<PcView | null>(null), [pcBusy, setPcBusy] = useState<string | null>(null), [pcError, setPcError] = useState<Retryable | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null), [connectOpen, setConnectOpen] = useState(false);
  const [revokedAllNote, setRevokedAllNote] = useState(false), [signedOutNote, setSignedOutNote] = useState(false);
  const [audit, setAudit] = useState<AuditInfo | null | undefined>(undefined), [relay, setRelay] = useState<RelayStatus | null>(null);
  const [relayBusy, setRelayBusy] = useState(false), [relayError, setRelayError] = useState<Retryable | null>(null);
  const hidden = useSyncExternalStore(onHidden, () => settings.hiddenPcs), [relayUsages, setRelayUsages] = useState<Readonly<Record<string, RelayUsage>>>({});
  const knownIds = useRef<Set<string> | null>(null), [out, setOut] = useState(false);

  /** This browser is let in no more: nothing of before stays here, and the page goes where today's does, to the sign-in. */
  const leave = useCallback(() => { setOut(true); letOut(); }, []);
  /** Whether this browser is still let in; null where the PC did not say. */
  const loadHealth = useCallback(async (): Promise<boolean | null> => {
    if (!ownLive) return null;
    try {
      const r = await fetch(`${own.address}/api/health?scope=bridge`, { cache: "no-store" });
      if (!r.ok) return null;
      const h = await r.json() as BridgeHealth;
      if (h.auth?.required && !h.auth.authenticated) { leave(); return false; }
      setHealth(h); if (h.relay) setRelay(h.relay);
      return true;
    } catch { return null; }
  }, [own.address, ownLive, leave]);

  const loadAccount = useCallback(async () => {
    if (!ownLive || watchOnly) { setAccount({ kind: "ok", data: { account: null } }); return; }
    setAccount({ kind: "loading" });
    try {
      const r = await fetch(`${own.address}/api/account/status`, { cache: "no-store" });
      if (r.ok) return setAccount({ kind: "ok", data: await r.json() as AccountStatus });
      const err = await readError(r, dw.account.loadFailed);
      setAccount({ kind: "error", error: err.code === "read_only" ? dw.account.watchNote : err.message });
    } catch { setAccount({ kind: "error", error: dw.account.loadFailed }); }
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
      if (knownIds.current !== null) { const fresh = list.find((d) => !d.through_account && !knownIds.current!.has(d.id)); if (fresh) { setPairedNote(dw.devices.pairedNotice(fresh.label)); setRevokedAllNote(false); } }
      knownIds.current = new Set(list.map((d) => d.id));
      setDevices(list); setRevokeAllLocal(body.revoke_all === "local_only"); setDevError(null); return list;
    } catch { return failed(dw.devices.loadFailed); }
    finally { if (check) setChecking(false); }
  }, [own.address, ownLive, loadHealth]);
  /** After what may have ended this browser's own way in. `ends`: it has, where the PC does not say otherwise. */
  const lookAgain = async (ends: boolean): Promise<void> => {
    const isIn = await loadHealth();
    if (isIn) { void loadAccount(); await loadDevices(); } else if (isIn === null && ends) leave();
  };

  useEffect(() => { void loadHealth(); void loadAccount(); void loadDevices(); }, [loadHealth, loadAccount, loadDevices]);
  // what was open to change something goes, and a code in it with it. To sign out is for whoever watches as well
  useEffect(() => { if (watchOnly) { setConnectOpen(false); setRenamingDev(null); setRenamingPc(null); setPcError(null); setRelayError(null); setConfirm((c) => c?.kind === "signOut" ? c : null); } }, [watchOnly]);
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

  const saveDeviceName = async (): Promise<void> => {
    if (watchOnly || !renamingDev || renamingDev.busy || !renamingDev.label.trim()) return;
    setRenamingDev({ ...renamingDev, busy: true, error: null });
    try {
      const r = await fetch(`${own.address}/api/devices/${encodeURIComponent(renamingDev.id)}`, { method: "PATCH", headers: MUTATE_HEADERS, body: JSON.stringify({ label: renamingDev.label.trim() }) });
      if (!r.ok) return setRenamingDev((c) => c ? { ...c, busy: false, error: dw.devices.renameFailed } : null);
      setRenamingDev(null); await loadDevices();
    } catch { setRenamingDev((c) => c ? { ...c, busy: false, error: dw.devices.renameFailed } : null); }
  };

  const pairThisBrowser = async (): Promise<void> => {
    if (watchOnly || pairingSelf) return;
    setPairingSelf(true); setDevError(null);
    let unused: string | null = null;
    try {
      const start = await fetch(`${own.address}/api/devices/pair/start`, { method: "POST", headers: MUTATE_HEADERS, body: "{}" });
      if (!start.ok) return setDevError(await whyNot(start, dw.devices.pairSelfFailed));
      const { code } = await start.json() as PairingCode;
      unused = code;
      const pair = await fetch(`${own.address}/api/devices/pair`, { method: "POST", headers: MUTATE_HEADERS, body: JSON.stringify({ code, label: navigator.userAgent.includes("Mobile") ? "Phone" : "Browser" }) });
      if (!pair.ok) return setDevError((await readError(pair, dw.devices.pairSelfFailed)).message);
      unused = null;
      if (!(await loadDevices())?.some((d) => d.current)) return setDevError(dw.devices.pairSelfFailed);
      void loadHealth();
    } catch { setDevError(dw.devices.pairSelfFailed); } finally {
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
      const data = await r.json().catch(() => null) as (RelayStatus & { error?: { code?: string; message?: string } }) | null;
      if (data && typeof data === "object" && "phase" in data) { setRelay(data); if (r.ok) { setRelayError(null); return null; } }
      const msg = data?.error?.code === "machine_profile" ? dw.devices.machineProfile : data?.error?.message ?? t.notDone;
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
        if (!r.ok) { const e = await readError(r, dw.devices.removeFailed(confirm.device.label)); return fail(e.code === "older_device" ? dw.devices.cannotRemoveOlder : e.code === "local_required" ? dw.devices.cannotRemoveLocal : e.code === "read_only" ? dw.devices.cannotRemoveWatch : dw.devices.removeFailed(confirm.device.label)); }
        setConfirm(null); await (confirm.device.current ? lookAgain(true) : loadDevices());
      } else if (confirm.kind === "pc") {
        const err = await mutatePc(confirm.pc, "DELETE");
        if (err) return fail(err);
        removed.add(confirm.pc.address); setConfirm(null);
      } else if (confirm.kind === "revokeAll") {
        const r = await fetch(`${own.address}/api/devices/revoke-all`, { method: "POST", headers: MUTATE_HEADERS, body: "{}" });
        if (!r.ok) return fail((await readError(r, dw.devices.revokeAllFailed)).message);
        setConfirm(null); setRevokedAllNote(true); setPairedNote(null); knownIds.current = new Set(); setDevices([]);
        // nothing that was asked for before tells who is let in now
        asked.current.shown = ++asked.current.begun;
        await lookAgain(auth?.via === "device" || auth?.via === "relay");
      } else if (confirm.kind === "signOut") {
        const r = await without(() => fetch(`${own.address}/api/auth`, { method: "DELETE" }));
        if (!r.ok) { void stayOn().catch(() => {}); return fail((await readError(r, dw.devices.signOutFailed)).message); }
        setConfirm(null); setSignedOutNote(true); await lookAgain(true);
      } else {
        const err = await relayAction("reset-identity", undefined, false);
        if (err) return fail(err);
        setConfirm(null);
      }
    } catch {
      fail(t.maybeDone);
      // the answer may have been lost after it was done
      if (await loadHealth()) void (confirm.kind === "signOut" ? stayOn().catch(() => {}) : loadDevices());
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
      if (screenAt(location.href).startsWith(`${HOME}${pc.address}/`)) go(`${HOME}/`, true);
    }
  };

  const onPaired = useCallback(() => void loadDevices(), [loadDevices]);
  const auth = health?.auth ?? null, openGate = auth?.via === "open", relayDirect = auth?.via !== "relay";
  const closesGate = health?.security?.pairing_gate === "open" && !health.security.token_configured;
  const pairUrl = location.protocol === "https:" && window.isSecureContext && !isLoopback(location.hostname) ? location.origin : null;
  const canCheck = !watchOnly && ownLive && (devices?.some((d) => d.via_relay) ?? false);
  const shownSidebarCount = allPcs.filter((p) => !hidden.includes(p.id ?? "local")).length || allPcs.length;
  const ownRuntime = [pcOf(own)?.runtime === "herdr-core" ? "herdr-core" : pcOf(own)?.runtime ? "herdr TUI" : null, pcOf(own)?.version].filter(Boolean).join(" ");
  const usageEntries = allPcs.map((pc) => [pc, relayUsages[pc.id ?? "local"]] as const).filter((e): e is readonly [PcView, RelayUsage] => e[1] !== undefined);
  const acc = account.data, accProvider = acc?.account_provider ? (dw.account.providers[acc.account_provider] ?? acc.account_provider) : null;
  const confirmDialog = confirm === null ? null : confirm.kind === "device" && confirm.blocked
    ? { title: dw.devices.cannotRemove(confirm.device.label), text: confirm.error ?? dw.devices.cannotRemoveLocal, yes: undefined, said: null }
    : confirm.kind === "device" ? { title: dw.devices.removeDeviceTitle(confirm.device.label), text: confirm.device.through_account ? dw.devices.removeAccountDeviceBody : dw.devices.removeDeviceBody, yes: dw.devices.removeDeviceConfirm, said: confirm.error }
    : confirm.kind === "pc" ? { title: dw.devices.removePcTitle(confirm.pc.name), text: dw.devices.removePcBody, yes: dw.devices.removePc, said: confirm.error }
    : confirm.kind === "revokeAll" ? { title: dw.devices.revokeAllTitle, text: dw.devices.revokeAllBody, yes: dw.devices.revokeAllBtn, said: confirm.error }
    : confirm.kind === "signOut" ? { title: dw.devices.signOutTitle, text: dw.devices.signOutBody, yes: dw.devices.signOutBtn, said: confirm.error }
    : { title: dw.devices.relayResetTitle, text: dw.devices.relayResetBody, yes: dw.devices.relayResetBtn, said: confirm.error };

  if (out) return <p role="status" className="px-4 py-3 text-sm text-dim">{dw.devices.signOutDone}</p>;
  return <>
    {!ownLive && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{dw.devices.awayPc(own.name || t.host)}</p>}

    <Card title={dw.account.title}>
      {watchOnly ? <Row icon={UserRound} label={dw.account.title} note={dw.account.watchNote} />
        : account.kind === "loading" ? <Row icon={UserRound} label={dw.account.title} note={dw.devices.loading} />
        : account.kind === "error" ? <AlertBox message={account.error ?? dw.account.loadFailed} retryLabel={dw.github.retry} onRetry={() => void loadAccount()} />
        : acc?.account ? (
          <Row icon={UserRound} label={accProvider ? dw.account.signedInWith(accProvider) : dw.account.inAccount}
            note={<>{dw.account.accountId}: <code className="font-mono">{acc.account.slice(0, 12)}</code>{acc.pc_add_required ? ` · ${dw.account.addRequired}` : acc.account_gone ? ` · ${dw.account.gone}` : acc.waiting_for_add ? ` · ${dw.account.waiting}` : ""}</>}>
            <a className={BTN} {...settingsLink(on, "environments", "account")}>{dw.account.manage}<ExternalLink size={13} aria-hidden="true" /></a>
          </Row>
        ) : <Row icon={UserRound} label={dw.account.title} note={dw.account.notInAccount}><a className={BTN} {...settingsLink(on, "environments", "account")}>{dw.account.signIn}<ExternalLink size={13} aria-hidden="true" /></a></Row>}
    </Card>

    <Card>
      <Row label={<>{own.name || t.host} <Badge tone="accent">{dw.devices.thisPc}</Badge></>} note={ownRuntime || undefined}>
        {canCheck && <button type="button" className={BTN} disabled={checking} onClick={() => void loadDevices(true)}>{checking ? dw.devices.checking : dw.devices.checkNow}</button>}
      </Row>
      {devError && <AlertBox message={devError} retryLabel={dw.github.retry} onRetry={() => void loadDevices()} />}
      {pairedNote && <p role="status" className="px-4 py-2 text-xs text-done">{pairedNote}</p>}
      {devices === null ? <p role="status" className="px-4 py-3 text-xs text-dim">{dw.devices.loading}</p>
        : devices.length === 0 ? (!openGate && <p className="px-4 py-3 text-xs text-dim">{dw.devices.none}</p>)
        : <div className="px-3 py-2"><div className="rounded-md border border-hair divide-y divide-hair">{[...devices].sort((a, b) => Number(b.current) - Number(a.current)).map((d) => {
          const kind = kindOf(d.label), blocked = watchOnly || (d.remote_revoke !== undefined && d.remote_revoke !== "allowed");
          return renamingDev?.id === d.id ? (
            <form key={d.id} className="flex flex-col gap-1.5 px-4 py-2.5" onSubmit={(e) => { e.preventDefault(); void saveDeviceName(); }}>
              <div className="flex items-center gap-1.5">
                <input className={`${INPUT} flex-1`} value={renamingDev.label} maxLength={48} autoFocus disabled={renamingDev.busy} aria-label={dw.devices.deviceName} onChange={(e) => setRenamingDev({ ...renamingDev, label: e.target.value, error: null })} />
                <button type="submit" className={TOOL} disabled={renamingDev.busy || !renamingDev.label.trim()} aria-label={dw.devices.saveName}><Check size={16} aria-hidden="true" /></button>
                <button type="button" className={TOOL} disabled={renamingDev.busy} aria-label={t.cancel} onClick={() => setRenamingDev(null)}><X size={16} aria-hidden="true" /></button>
              </div>
              {renamingDev.error && <p role="alert" className="text-xs text-blocked">{renamingDev.error}</p>}
            </form>
          ) : (
            <Row key={d.id} icon={kind === dw.devices.kinds.phone || kind === dw.devices.kinds.tablet ? Smartphone : Laptop}
              label={<>{d.label}{kind && <> <Badge>{kind}</Badge></>}{d.through_account && <> <Badge>{dw.devices.throughAccount}</Badge></>}{d.current && <> <Badge tone="accent">{dw.devices.current}</Badge></>}</>}
              note={<>{d.connection && !watchOnly && <span className="mr-1.5 inline-block size-1.75 rounded-full bg-done align-middle" aria-hidden="true" />}{deviceLine(d, watchOnly, now)}{d.not_me_waiting && <span className="block text-blocked">{dw.devices.notMe}</span>}</>}>
              {!watchOnly && ownLive && <>
                <button type="button" className={`${SMALL} text-dim`} aria-label={dw.devices.renameDevice(d.label)} onClick={() => setRenamingDev({ id: d.id, label: d.label, busy: false, error: null })}><Pencil size={14} aria-hidden="true" /></button>
                <button type="button" className={`${SMALL} text-dim`} aria-label={dw.devices.removeDevice(d.label)} onClick={() => setConfirm({ kind: "device", device: d, blocked, busy: false, error: blocked ? (d.remote_revoke === "older" ? dw.devices.cannotRemoveOlder : d.remote_revoke === "unorderable" ? dw.devices.cannotRemoveLocal : dw.devices.cannotRemoveWatch) : null })}><Trash2 size={14} aria-hidden="true" /></button>
              </>}
            </Row>
          );
        })}</div></div>}

      {openGate && !watchOnly && ownLive && <Row icon={Shield} label={dw.devices.thisDeviceUnpaired} note={dw.devices.openGateNote}><button type="button" className={BTN_PRIMARY} disabled={pairingSelf} onClick={() => void pairThisBrowser()}>{pairingSelf ? dw.devices.pairingSelf : dw.devices.pairSelf}</button></Row>}

      {others.length > 0 && <>
        {pcError && <AlertBox message={pcError.message} retryLabel={dw.github.retry} disabled={pcBusy !== null} onRetry={pcError.retry} />}
        {others.map((pc) => {
          const live = isOn(pc), tried = !live && !pc.cut && ["connecting", "lost", "off"].includes(pc.connection), away = isAway(pcs, pc), kept = !isReached(pc.address) && pc.way !== "hc" && !watchOnly && ownLive;
          const rt = live && pcOf(pc)?.runtime ? [pcOf(pc)?.runtime === "herdr-core" ? "herdr-core" : "herdr TUI", pcOf(pc)?.version].filter(Boolean).join(" ") : null;
          return (
            <Row key={pc.address}
              label={<>{tried ? <LoaderCircle size={12} className="-ml-0.5 mr-1.5 inline-block animate-spin align-middle text-accent" aria-hidden="true" /> : <span className={`mr-2 inline-block size-2 rounded-full align-middle ${live ? "bg-done" : "border border-dim"}`} aria-hidden="true" />}<span className={away ? "text-dim" : ""}>{pc.name}</span> <Badge>{pc.way === "address" ? t.ways["address"] ?? "Address" : pc.way === "hc" ? "herdr-core" : "PC"}</Badge>{hidden.includes(pc.id!) && <> <Badge tone="warn">{dw.devices.hiddenInSidebar}</Badge></>}</>}
              note={[pc.cut ? dw.devices.disconnected : tried && pc.connection !== "connecting" ? dw.devices.reconnecting : t.connection[live ? "live" : pc.connection], rt, pc.way === "hc" ? dw.devices.hcNote : null].filter(Boolean).join(" · ")}>
              {kept && <>
                <button type="button" className={`${SMALL} text-dim`} disabled={pcBusy === pc.id} aria-label={`${dw.devices.renamePc} ${pc.name}`} title={dw.devices.renamePc} onClick={() => setRenamingPc(pc)}><Pencil size={14} aria-hidden="true" /></button>
                <button type="button" className={`${SMALL} text-dim`} disabled={pcBusy === pc.id} aria-label={`${pc.cut ? dw.devices.connect : dw.devices.disconnect} ${pc.name}`} title={pc.cut ? dw.devices.connect : dw.devices.disconnect} onClick={() => void mutatePc(pc, "PATCH", { enabled: pc.cut === true }, true)}>{pc.cut ? <Plug size={14} aria-hidden="true" /> : <Unplug size={14} aria-hidden="true" />}</button>
                <button type="button" className={`${SMALL} text-dim`} disabled={pcBusy === pc.id} aria-label={`${dw.devices.removePc} ${pc.name}`} title={dw.devices.removePc} onClick={() => setConfirm({ kind: "pc", pc, busy: false, error: null })}><Trash2 size={14} aria-hidden="true" /></button>
              </>}
            </Row>
          );
        })}
      </>}

      {!watchOnly && <div className="px-4 py-3"><button type="button" className={`${BTN_PRIMARY} w-full`} disabled={!ownLive} onClick={() => setConnectOpen(true)}><Plus size={15} aria-hidden="true" />{dw.devices.addConnection}</button></div>}
    </Card>

    <Fold title={dw.devices.moreSettings}>
      {load}
      {allPcs.length >= 2 && (
        <Card title={dw.devices.showInSidebar} note={dw.devices.showInSidebarNote}>
          {allPcs.map((pc) => {
            const shown = !hidden.includes(pc.id ?? "local") || shownSidebarCount <= 0;
            return <Row key={pc.address} label={pc.name || t.host} note={pc.id === null ? dw.devices.hostNote : undefined}><Toggle label={dw.devices.showPcInSidebar(pc.name || t.host)} checked={shown} disabled={shown && shownSidebarCount <= 1} onChange={(v) => toggleSidebarPc(pc, v)} /></Row>;
          })}
        </Card>
      )}

      <Card title={dw.devices.devicesAndAccess}>
        {relay?.direct !== undefined && relay.phase !== "off" && <Row label={dw.devices.directConnection} note={relay.direct.on ? dw.devices.directOn : dw.devices.directOff}>{!watchOnly && relayDirect && ownLive && <Toggle label={dw.devices.directConnection} checked={relay.direct.on} disabled={relayBusy} onChange={(v) => void relayAction("direct", { on: v })} />}</Row>}
        {revokedAllNote && <p role="status" className="px-4 py-2 text-xs text-done">{dw.devices.revokeAllDone}</p>}
        {devices !== null && devices.some((d) => !d.through_account) && <Row label={dw.devices.revokeAll} note={revokeAllLocal ? dw.devices.revokeAllLocalOnly : dw.devices.revokeAllDesc}>{!watchOnly && !revokeAllLocal && ownLive && <button type="button" className={BTN} onClick={() => setConfirm({ kind: "revokeAll", busy: false, error: null })}>{dw.devices.revokeAllBtn}</button>}</Row>}
        {signedOutNote && <p role="status" className="px-4 py-2 text-xs text-done">{dw.devices.signOutDone}</p>}
        {canSignOut(auth) && !signedOutNote && ownLive && <Row label={dw.devices.signOutPc} note={dw.devices.signOutDesc}><button type="button" className={BTN} onClick={() => setConfirm({ kind: "signOut", busy: false, error: null })}>{dw.devices.signOutPc}</button></Row>}
        <Row label={dw.devices.auditLabel} note={<>{dw.devices.auditDesc}{audit !== undefined && <span className="mt-1 block">{audit === null ? dw.devices.auditCli : <code className="font-mono wrap-anywhere">{audit.path}</code>}{audit?.last_error?.code ? ` ${dw.devices.auditFailed(audit.last_error.code)}` : ""}</span>}</>}><span className="text-xs text-dim">{audit?.last_error?.code ? dw.devices.auditNotWriting : dw.devices.auditAlwaysOn}</span></Row>
      </Card>

      {children}

      {relay && !watchOnly && relayDirect && ownLive && (
        <Card title={dw.devices.relayTitle}>
          <Row label={dw.devices.relaySwitch} note={<>{relayText(relay)}{closesGate && relay.phase === "off" && relay.blocked === null && <span className="mt-1 block">{dw.devices.relayClosesGate}</span>}</>}>{relay.blocked === null && <Toggle label={dw.devices.relaySwitch} checked={relay.phase !== "off"} disabled={relayBusy} onChange={(v) => void relayAction(v ? "start" : "stop")} />}</Row>
          {relayError && <AlertBox message={relayError.message} retryLabel={dw.github.retry} disabled={relayBusy} onRetry={relayError.retry} />}
          {relay.blocked !== "serve_only" && <Row label={dw.devices.relayReset} note={dw.devices.relayResetDesc}><button type="button" className={BTN} disabled={relayBusy} onClick={() => setConfirm({ kind: "resetRelay", busy: false, error: null })}>{dw.devices.relayResetBtn}</button></Row>}
        </Card>
      )}

      {usageEntries.length > 0 && (
        <Card title={dw.devices.relayData} note={dw.devices.relayDataNote}>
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

    {connectOpen && <ConnectDialog own={own} pairUrl={pairUrl} relayOnline={relay?.phase === "online" && relayDirect} onPaired={onPaired} onClose={() => setConnectOpen(false)} />}
    {renamingPc && <Rename title={dw.devices.renamePc} label={dw.devices.pcName} save={dw.devices.save} name={renamingPc.name} most={100} onName={(name) => void mutatePc(renamingPc, "PATCH", { name }, true)} onClose={() => setRenamingPc(null)} />}
    {confirmDialog && confirm && <Sure title={confirmDialog.title} text={confirmDialog.text} said={confirmDialog.said} yes={confirmDialog.yes} busy={confirm.busy} act={() => void runConfirm()} onClose={() => setConfirm(null)} />}
  </>;
}

/** Add a connection: a six-digit code or a link through the relay, whichever was made last, as the PC keeps one; and a PC by its address. */
function ConnectDialog({ own, pairUrl, relayOnline, onPaired, onClose }: { own: PcView; pairUrl: string | null; relayOnline: boolean; onPaired: () => void; onClose: () => void }) {
  const [tab, setTab] = useState<"code" | "address">("code");
  const [code, setCode] = useState<PairingCode | null>(null), [codeExpired, setCodeExpired] = useState(false), [offer, setOffer] = useState<RelayOffer | null>(null);
  const [busy, setBusy] = useState<"code" | "link" | "cancel" | null>(null), [failed, setFailed] = useState<{ of: "code" | "link"; message: string } | null>(null);
  const [copied, setCopied] = useState<"link" | "pc" | "relay" | null>(null);
  const [addr, setAddr] = useState(""), [addrBusy, setAddrBusy] = useState(false), [addrError, setAddrError] = useState<string | null>(null), [addrDone, setAddrDone] = useState<string | null>(null);
  /** Without it this PC has no address that a phone reaches from everywhere. */
  const [tailscale, setTailscale] = useState<{ platform?: string; tailscale?: { state: string } } | null>(null), noTailscale = tailscale?.tailscale?.state;
  useEffect(() => {
    if (tab !== "address") return;
    let live = true;
    void fetch(`${own.address}/api/access`, { cache: "no-store" }).then(async (r) => { if (r.ok) { const told = await r.json() as typeof tailscale; if (live) setTailscale(told); } }).catch(() => {});
    return () => { live = false; };
  }, [tab, own.address]);
  const [tickNow, setTickNow] = useState(() => Date.now()), codeInputRef = useRef<HTMLInputElement>(null), asked = useRef<string | null>(null);
  /** The devices from before the code was made: any other one has used it. */
  const before = useRef<ReadonlySet<string>>(new Set()), held = useRef<Held | null>(null), turn = useRef(0);
  const secure = window.isSecureContext, wholeCode = addr.trim().startsWith("ovis-pc:");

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
      if (Date.parse((code ?? offer)!.expires_at) <= now) { clear(); setCodeExpired(code !== null); }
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
        if ([...now].some((id) => !before.current.has(id))) { drop(); setCodeExpired(false); onPaired(); }
      } catch { /* retry next tick */ }
    };
    const timer = setInterval(() => void poll(), 1000);
    void poll();
    return () => { active = false; clearInterval(timer); };
  }, [code, offer, paired, drop, onPaired]);

  const make = async (what: "code" | "link"): Promise<void> => {
    const mine = turn.current;
    setBusy(what); setFailed(null); setCodeExpired(false);
    try {
      // before it is made: whoever uses it at once is among them otherwise
      const known = await paired();
      if (known instanceof Response) return setFailed({ of: what, message: await whyNot(known, dw.devices.loadFailed) });
      if (mine !== turn.current) return;
      const r = what === "code" ? await fetch(`${own.address}/api/devices/pair/start`, { method: "POST", headers: MUTATE_HEADERS, body: "{}" })
        // one of its own: the link would carry a code that another window shows, and end it with this one
        : await fetch(`${own.address}/api/relay/offer`, { method: "POST", headers: { ...UPDATE_HEADERS, "x-ovis-pairing": "new" } });
      if (!r.ok) return setFailed({ of: what, message: await whyNot(r, t.notDone) });
      const made = await r.json() as PairingCode | RelayOffer, is = "code" in made ? { code: made.code } : made.pairing ? { id: made.pairing.id } : null;
      if (mine !== turn.current) { if (is) await endAtPc(own.address, is); return; }
      held.current = is; before.current = known;
      setTickNow(Date.now()); setCopied(null);
      setCode("code" in made ? made : null); setOffer("code" in made ? null : made);
    } catch { setFailed({ of: what, message: t.maybeDone }); } finally { setBusy(null); }
  };
  const cancel = async (what: Held): Promise<void> => {
    setBusy("cancel"); setFailed(null);
    try { const r = await endAtPc(own.address, what); if (r.ok) clear(); else setFailed({ of: "code", message: await whyNot(r, t.notDone) }); } catch { setFailed({ of: "code", message: t.maybeDone }); } finally { setBusy(null); }
  };

  const submitAddress = async (e: FormEvent) => {
    e.preventDefault();
    const target = addr.trim(), rawCode = (codeInputRef.current?.value ?? "").replace(/\s/g, "");
    if (!target || addrBusy || !secure) return;
    setAddrBusy(true); setAddrError(null); setAddrDone(null);
    // what is said of one address is not said of the next one that is typed meanwhile
    asked.current = target;
    const current = (): boolean => asked.current === target;
    try {
      const r = await fetch("/api/machines/address", { method: "POST", headers: MACHINE_HEADERS, body: JSON.stringify({ address: target, code: rawCode }) });
      if (!r.ok) {
        const err = await readError(r, dw.devices.addrErrors["fallback"]!);
        if (current()) setAddrError(dw.devices.addrErrors[err.code?.startsWith("address_pc_") ? err.code.slice("address_pc_".length) : ""] ?? err.message);
        return;
      }
      const body = await r.json() as { machine?: { name?: string } };
      if (!current()) return;
      if (codeInputRef.current) codeInputRef.current.value = "";
      setAddr(""); setAddrDone(dw.devices.pcAdded(body.machine?.name ?? target));
    } catch { if (current()) setAddrError(dw.devices.addrErrors["fallback"]!); } finally { setAddrBusy(false); }
  };

  const left = code ? formatCountdown(code.expires_at, tickNow) : null, offerLeft = offer ? formatCountdown(offer.expires_at, tickNow) : null;
  const qrLink = code && pairUrl ? `${pairUrl.replace(/\/$/, "")}/?pair=${code.code}` : null;

  return (
    <Window title={dw.devices.addConnection} wide onClose={onClose}>
      <div className="flex-none px-5 pt-1"><div role="tablist" className="flex gap-0.5 rounded-md border border-hair bg-input p-0.5">{(["code", "address"] as const).map((id) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`min-h-8 flex-1 rounded-sm px-2.5 text-xs touch:min-h-10 ${tab === id ? "bg-tab font-medium text-strong shadow-card" : "text-dim hover:text-text"}`}>{id === "code" ? dw.devices.tabCode : dw.devices.tabAddress}</button>)}</div></div>
      <div className="scrolls flex flex-1 flex-col gap-4 px-5 py-4">
        {tab === "code" ? <>
          <div className="flex flex-col gap-3">
            <p className="text-xs text-dim">{dw.devices.enterCodeHint}</p>
            {code === null ? <div className="flex flex-wrap items-center gap-2"><button type="button" className={BTN_PRIMARY} disabled={busy !== null} onClick={() => void make("code")}>{busy === "code" ? dw.devices.gettingCode : dw.devices.getCode}</button>{codeExpired && <span role="status" className="text-xs text-dim">{dw.devices.codeExpired}</span>}</div> : (
              <div className="flex flex-col gap-3 rounded-lg border border-hair bg-frame p-3" role="status">
                {qrLink && <QrSvg value={qrLink} label={dw.devices.qrLabel} />}
                <output className="font-mono text-2xl font-semibold tracking-widest text-strong select-all">{`${code.code.slice(0, 3)} ${code.code.slice(3)}`}</output>
                {left && <p className="text-xs text-dim">{dw.devices.expiresIn(left)}</p>}
                <div className="flex flex-wrap gap-2">
                  {qrLink && <button type="button" className={BTN} onClick={() => void copy(qrLink).then((ok) => { if (ok) setCopied("link"); })}><Copy size={14} aria-hidden="true" />{copied === "link" ? dw.devices.copied : dw.devices.copyLink}</button>}
                  {code.for_pc && <button type="button" className={BTN} onClick={() => void copy(code.for_pc!).then((ok) => { if (ok) setCopied("pc"); })}><Copy size={14} aria-hidden="true" />{copied === "pc" ? dw.devices.copied : dw.devices.copyForPc}</button>}
                  <button type="button" className={BTN} disabled={busy !== null} onClick={() => void make("code")}><RefreshCw size={14} aria-hidden="true" />{dw.devices.newCode}</button>
                  <button type="button" className={BTN_DANGER} disabled={busy !== null} onClick={() => void cancel({ code: code.code })}>{dw.devices.cancelCode}</button>
                </div>
                {copied === "pc" && <p className="text-xs text-dim">{dw.devices.copiedForPc}</p>}
              </div>
            )}
            {failed?.of === "code" && <p role="alert" className="text-xs text-blocked">{failed.message}</p>}
          </div>
          {relayOnline && (
            <div className="flex flex-col gap-2.5 border-t border-hair pt-3">
              <p className="text-xs font-semibold text-strong">{dw.devices.relayOfferTitle}</p>
              {offer === null ? <div><button type="button" className={BTN} disabled={busy !== null} onClick={() => void make("link")}>{busy === "link" ? dw.devices.gettingCode : dw.devices.relayOfferBtn}</button></div> : (
                <div className="flex flex-col gap-2.5 rounded-lg border border-hair bg-frame p-3" role="status">
                  <QrSvg value={offer.url} label={dw.devices.relayQrLabel} size={132} />
                  {offerLeft && <p className="text-xs text-dim">{dw.devices.expiresIn(offerLeft)}</p>}
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={BTN} onClick={() => void copy(offer.url).then((ok) => { if (ok) setCopied("relay"); })}><Copy size={14} aria-hidden="true" />{copied === "relay" ? dw.devices.copied : dw.devices.copyLink}</button>
                    <button type="button" className={BTN} disabled={busy !== null} onClick={() => void make("link")}><RefreshCw size={14} aria-hidden="true" />{dw.devices.newCode}</button>
                  </div>
                </div>
              )}
              {failed?.of === "link" && <p role="alert" className="text-xs text-blocked">{failed.message}</p>}
            </div>
          )}
        </> : <>
          {(noTailscale === "missing" || noTailscale === "stopped") && <div className="flex flex-col items-start gap-2 border-b border-hair pb-4">
            <p className="text-xs text-dim">{noTailscale === "missing" ? dw.devices.noTailscale : dw.devices.tailscaleOff}</p>
            {noTailscale === "missing" && <a className={BTN} href={`https://tailscale.com/download${({ darwin: "/mac", win32: "/windows", linux: "/linux" } as Record<string, string>)[tailscale?.platform ?? ""] ?? ""}`} target="_blank" rel="noreferrer">{dw.devices.getTailscale}</a>}
          </div>}
          <form className="flex flex-col gap-2.5" onSubmit={(e) => void submitAddress(e)}>
            <p className="text-xs text-dim">{dw.devices.addressDesc}</p>
            <label className="flex flex-col gap-1 text-xs font-medium text-strong">{dw.devices.pcAddress}<input className={INPUT} type="url" inputMode="url" value={addr} placeholder="https://my-pc.example.com" autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => { if (codeInputRef.current) codeInputRef.current.value = ""; asked.current = null; setAddrError(null); setAddrDone(null); setAddr(e.target.value); }} /></label>
            {!wholeCode && <label className="flex flex-col gap-1 text-xs font-medium text-strong">{dw.devices.pairingCode}<input ref={codeInputRef} className={`${INPUT} font-mono`} type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="000000" required pattern="\d{3} ?\d{3}" spellCheck={false} disabled={addrBusy || !secure} /></label>}
            {!wholeCode && <p className="text-xs text-dim">{dw.devices.codeLocation}</p>}
            {!secure && <p className="text-xs text-dim">{dw.devices.needsHttps}</p>}
            <div className="pt-1"><button type="submit" className={BTN_PRIMARY} disabled={!addr.trim() || addrBusy || !secure}>{addrBusy ? dw.devices.connectingPc : dw.devices.connectPc}</button></div>
            {addrDone && <p role="status" className="text-xs text-done">{addrDone}</p>}
            {addrError && <p role="alert" className="text-xs text-blocked">{addrError}</p>}
          </form>
        </>}
      </div>
    </Window>
  );
}

/** Inline SVG QR code: always dark modules on white so phone cameras scan reliably in dark mode. */
function QrSvg({ value, label, size = 148 }: { value: string; label: string; size?: number | undefined }) {
  const { path, cells } = useMemo(() => {
    const qr = qrcode(0, "M"); qr.addData(value); qr.make();
    const n = qr.getModuleCount(); let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { path: d, cells: n + 8 };
  }, [value]);
  return <svg className="block flex-none rounded-md" viewBox={`0 0 ${cells} ${cells}`} width={size} height={size} role="img" aria-label={label} shapeRendering="crispEdges"><rect width={cells} height={cells} fill="#ffffff" /><path d={path} fill="#000000" /></svg>;
}
