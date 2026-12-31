import { Copy, LoaderCircle, RotateCw, Smartphone, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { copy } from "./copy.ts";
import { SMALL } from "./parts.tsx";
import { recall, remember } from "./remember.ts";
import { dw } from "./settings-devices-words.ts";
import { BTN, BTN_PRIMARY, readError } from "./settings-parts.tsx";
import { use } from "./used.ts";
import { ACCOUNT, fetch, SERVED } from "./way.ts";
import { language, t } from "./words.ts";

export interface PairedDevice {
  id: string; label: string; role: "drive" | "watch"; created_at: string; last_seen_at: string | null; current: boolean;
  via_relay?: true; through_account?: true; not_me_waiting?: true; remote_revoke?: "allowed" | "older" | "unorderable" | "read_only";
  connection?: { route: "lan" | "tailscale" | "relay"; rtt_ms: number | null };
}
export interface PairingCode { code: string; expires_at: string }

export const MUTATE_HEADERS = { "content-type": "application/json", "x-herdr-machine": "1" };
export const MACHINE_HEADERS = { "content-type": "application/json", "x-herdr-machine": "1", "x-herdr-update": "1" };
export const UPDATE_HEADERS = { "content-type": "application/json", "x-herdr-update": "1" };
/** Why the PC did not, in its words. One that takes devices through its account alone gives no code to any page. */
export const whyNot = async (r: Response, fallback: string): Promise<string> => { const { code, message } = await readError(r, fallback); return code === "machine_profile" ? dw.devices.machineProfile : message; };
/** What this window made and the PC still takes, by the name the PC knows it by: with that it ends this one alone, and never a newer one of another window. */
export type Held = { code: string } | { id: string };
export const endAtPc = (address: string, what: Held): Promise<Response> => fetch(`${address}/api/devices/pair/cancel`, { method: "POST", keepalive: true, headers: MUTATE_HEADERS, body: JSON.stringify(what) });

export interface RelayStatus {
  phase: "off" | "connecting" | "online" | "error"; blocked: "serve_only" | "identity_unreadable" | null; error: string | null; sessions: number; direct?: { on: boolean };
  /** What the relay lets this PC in by, on Ovis's own relays: `refused` until it has let it in again. */
  pass?: { state: "ok" | "no_account" | "not_listed" | "limit" | "unavailable"; relay: string | null; enforce_at: string | null; refused: boolean };
}
/** What Tailscale on this PC has for a phone. */
export interface Access { platform?: string; tailscale?: { state: "missing" | "stopped" | "running"; serving_url?: string | null; serve_command?: string | null } }

export function relayText(s: RelayStatus): string {
  if (s.blocked === "serve_only") return dw.devices.relayServeOnly;
  if (s.blocked === "identity_unreadable") return dw.devices.relayIdentityUnreadable;
  const pass = s.pass;
  if (pass && pass.state !== "ok") {
    if (pass.refused && s.phase === "error") return dw.devices.relayPass[pass.state];
    if (passProblem(s) === "not_listed") return dw.devices.relayPass.not_listed;
    if (s.phase === "online" && pass.relay !== null && pass.relay !== "ok" && pass.enforce_at !== null) return dw.devices.relayUntil(new Date(pass.enforce_at).toLocaleDateString(language));
  }
  return s.phase === "off" ? dw.devices.relayOff : s.phase === "connecting" ? dw.devices.relayConnecting : s.phase === "online" ? dw.devices.relayOnline(s.sessions) : dw.devices.relayError(s.error ?? t.notDone);
}

/** GET /api/machines/settings (packages/protocol/machines.ts, MachineSettings). */
export interface DamagedLists { set_aside?: string[] }
/** Which lists of other PCs this one started without, as they were damaged: a PC that stood on one is missing until somebody adds it again. */
export const damagedText = ({ set_aside: files = [] }: DamagedLists): string | null => files.length > 0 ? dw.devices.setAside(files.join(", ")) : null;

const isLoopback = (host: string): boolean => /^(?:(?:.+\.)?localhost|127(?:\.\d+){3}|\[::1\]|::1)$/.test(host);
/** The address by which a phone finds this PC: that of this page, where it is one, or what Tailscale has for it. One without https is for the same network alone, and comes last. null: there is none; undefined: the PC has not told yet. */
export function phoneAddress(access: Access | null | undefined, page: Pick<Location, "protocol" | "hostname" | "origin"> = location, served = SERVED): string | null | undefined {
  const own = served && !isLoopback(page.hostname) ? page.origin : null;
  if (own !== null && page.protocol === "https:") return own;
  return access === undefined ? undefined : access?.tailscale?.serving_url || own;
}
/** The six digits that a link through the relay carries: the PC takes them from whoever types them at its address too. Nothing where the link has none that can be read. */
export function codeOf(link: string): string | null {
  try {
    const text = atob(/#offer=([\w-]+)$/.exec(link)![1]!.replaceAll("-", "+").replaceAll("_", "/")), { code } = JSON.parse(text) as { code?: unknown };
    return typeof code === "string" && /^\d{6}$/.test(code) ? code : null;
  } catch { return null; }
}
/** Its name without what stands around it; nothing where it is none. */
export const hostOf = (address: string | undefined): string => { try { return new URL(address ?? "").host; } catch { return ""; } };
/** Tailscale is one step from giving this PC such an address. */
export const isStep = (access: Access | null | undefined): boolean => { const it = access?.tailscale; return it !== undefined && !it.serving_url && (it.state !== "running" || Boolean(it.serve_command)); };

const STEP_MS = 3000;
/** What Tailscale has, asked again while a step of it stands here (`watched`): who turns it on elsewhere finds the next one. */
export function useAccess(at: string, watched: boolean, isLive = true): [Access | null | undefined, (access: Access) => void] {
  const [access, setAccess] = useState<Access | null>();
  const ask = useCallback(async (): Promise<Access | null> => { try { const r = await fetch(`${at}/api/access`, { cache: "no-store" }); return r.ok ? await r.json() as Access : null; } catch { return null; } }, [at]);
  useEffect(() => { if (!isLive) return; let live = true; void ask().then((told) => { if (live) setAccess(told); }); return () => { live = false; }; }, [ask, isLive]);
  useEffect(() => {
    if (!watched) return;
    let live = true;
    const look = (): void => { if (!document.hidden) void ask().then((told) => { if (live && told) setAccess(told); }); };
    const timer = setInterval(look, STEP_MS);
    addEventListener("focus", look);
    return () => { live = false; clearInterval(timer); removeEventListener("focus", look); };
  }, [ask, watched]);
  return [access, setAccess];
}

export function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false), label = copied ? dw.devices.copied : t.copy;
  return <p className="flex max-w-full items-center gap-1 self-stretch rounded-md border border-hair bg-well py-0.5 pr-0.5 pl-3"><code className="min-w-0 flex-1 font-mono text-xs text-strong wrap-anywhere">{text}</code><button type="button" {...use("connect_copy_link")} className={SMALL} aria-label={label} title={label} onClick={() => void copy(text).then(setCopied)}><Copy size={14} aria-hidden="true" /></button></p>;
}

/** The step that Tailscale still needs, each a press: to get it, to turn it on, and to have it open this PC to the devices of its login. The command shows only where it refused that. */
export function TailscaleStep({ at, access, onAccess }: { at: string; access: Access | null; onAccess: (access: Access) => void }) {
  const [busy, setBusy] = useState(false), [noApp, setNoApp] = useState(false), [refused, setRefused] = useState<{ operator: boolean; unknown: boolean } | null>(null);
  const { state, serve_command: command } = access?.tailscale ?? {}, platform = access?.platform ?? "";
  const press = async (what: "open" | "serve"): Promise<void> => {
    setBusy(true); setRefused(null);
    const failed = (error?: { code?: string; operator?: boolean }): void => { if (what === "open") setNoApp(true); else setRefused({ operator: error?.operator === true, unknown: error?.code === "tailscale_owner_unknown" }); };
    try {
      const r = await fetch(`${at}/api/access/tailscale/${what}`, { method: "POST", headers: { "x-herdr-machine": "1" } });
      if (!r.ok) failed((await r.json().catch(() => null) as { error?: { code?: string; operator?: boolean } } | null)?.error);
      else if (what === "serve") onAccess(await r.json() as Access);
    } catch { failed(); } finally { setBusy(false); }
  };
  const line = (text: string): ReactNode => <p className="text-xs text-dim">{text}</p>;
  if (state === "missing") return <>{line(dw.devices.noTailscale)}<a {...use("connect_tailscale")} className={BTN} href={`https://tailscale.com/download${({ darwin: "/mac", win32: "/windows", linux: "/linux" } as Record<string, string>)[platform] ?? ""}`} target="_blank" rel="noreferrer">{dw.devices.getTailscale}</a></>;
  if (state === "stopped") return noApp || (platform !== "darwin" && platform !== "win32") ? line(dw.devices.tailscaleOff) : <>{line(dw.devices.tailscaleStopped)}<button type="button" {...use("connect_tailscale")} className={BTN} disabled={busy} onClick={() => void press("open")}>{dw.devices.openTailscale}</button></>;
  if (!command) return line(dw.devices.tailscaleUnknown);
  return <>
    {line(dw.devices.tailscaleUnserved)}
    <button type="button" {...use("connect_tailscale")} className={BTN} disabled={busy} onClick={() => void press("serve")}>{busy ? dw.devices.serving : dw.devices.serve}</button>
    {refused?.unknown && <p role="alert" className="text-xs text-blocked">{dw.devices.tailscaleOwner}</p>}
    {refused && !refused.unknown && <>
      <p role="alert" className="text-xs text-blocked">{dw.devices.serveRefused}</p><Command text={command} />
      {refused.operator && <>{line(dw.devices.serveOperator)}<Command text="sudo tailscale set --operator=$USER" /></>}
    </>}
  </>;
}

/** Under today's name: it was put away once, there or here. */
const WARNED = "ovis:relay-only-warning-dismissed";
/** A device that was stolen can shut its owner out of a PC that nothing else reaches. */
function OnlyRelay() {
  const [away, setAway] = useState(() => recall(WARNED) === "1");
  return away ? null : <div className="flex items-start gap-2 self-stretch text-xs text-dim">
    <TriangleAlert size={14} className="mt-px flex-none text-notice" aria-hidden="true" /><p className="min-w-0 flex-1">{dw.devices.onlyRelay}</p>
    <button type="button" className={`${SMALL} -my-1`} aria-label={dw.devices.putAway} title={dw.devices.putAway} onClick={() => { remember(WARNED, "1"); setAway(true); }}><X size={14} aria-hidden="true" /></button>
  </div>;
}

/** Why the relay keeps this PC out; and, where it lets it in all the same, that the account does not list the PC: a device that signs in by the account then cannot open it, however well the relay looks. */
export function passProblem({ phase, pass }: Pick<RelayStatus, "phase" | "pass">): NonNullable<RelayStatus["pass"]>["state"] | null {
  return pass && ((phase === "error" && pass.refused) || (phase === "online" && pass.state === "not_listed")) ? pass.state : null;
}

/** The relay for a phone, in the words of today's guide: what it is for and what it closes stand here before anything is turned on. `children`: its QR code, once it is on. */
export function RelayWay({ relay, first, closesGate, only, busy, failed, turnOn, children }: { relay: RelayStatus; /** Nothing else leads here: it is what to press. */ first: boolean; closesGate: boolean; only: boolean; busy: boolean; failed: string | null; turnOn: () => void; children: ReactNode }) {
  const isOff = relay.phase === "off" && relay.blocked === null, pass = passProblem(relay);
  const press = (Icon: typeof Smartphone, text: string): ReactNode => <button type="button" {...use("connect_relay")} className={first ? BTN_PRIMARY : BTN} disabled={busy} onClick={turnOn}><Icon size={15} aria-hidden="true" />{text}</button>;
  return <>
    {isOff && relay.error === null && <><p className="text-sm text-strong">{dw.devices.reach}</p>{closesGate && <p className="text-xs text-dim">{dw.devices.gateNote}</p>}{press(Smartphone, dw.devices.turnOn)}</>}
    {isOff && relay.error !== null && <><p role="alert" className="text-xs text-blocked">{dw.devices.notOn(relay.error)}</p>{press(RotateCw, dw.github.retry)}</>}
    {isOff && failed !== null && failed !== relay.error && <p role="alert" className="text-xs text-blocked">{failed}</p>}
    {relay.phase === "online" && relay.blocked === null ? <>{pass === "not_listed" && <p role="alert" className="text-xs text-blocked">{dw.devices.relayPass.not_listed}</p>}{children}</> : !isOff && <p role="status" className="flex items-center gap-2 text-xs text-dim">{relay.phase === "connecting" && <LoaderCircle size={14} className="flex-none animate-spin text-accent" aria-hidden="true" />}<span className="min-w-0 wrap-anywhere">{relayText(relay)}</span></p>}
    {pass !== null && pass !== "ok" && pass !== "unavailable" && <a {...use("connect_account")} className={BTN} href={ACCOUNT}>{pass === "limit" ? dw.account.manage : dw.account.signIn}</a>}
    {only && relay.blocked === null && <OnlyRelay />}
  </>;
}
