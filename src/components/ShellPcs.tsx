import "./ShellPcs.css";

import { useEffect, useMemo, useRef, useState } from "react";
import { Monitor } from "lucide-react";

import type { Machine } from "../../shared/machines.ts";
import { useT } from "../lib/i18n.ts";
import { serverIdOfPath, serverScopePath } from "../lib/shellMode.ts";
import type { AccountOtherPc } from "../lib/relay/otherPcs.ts";
import { pcReachability, type PcReachability } from "../lib/relay/pcReachability.ts";
import type { PcStatus, ProbeTarget } from "../lib/relay/pcStatus.ts";
import type { RelayDeviceStore, ShellDeviceStore } from "../lib/relay/device.ts";
import type { createPcSweep as createPcSweepType } from "../lib/relay/pcSweep.ts";
import type { PcOpenReason } from "../lib/relay/pcPick.ts";
import type { RelayFailure } from "../lib/relay/shellState.ts";
import { pcOpenReasonText } from "./pcOpenReasonText.ts";
import { relayFailureText } from "./relayFailureText.ts";
import { StatusDot } from "./StatusDot.tsx";

interface ShellPc { readonly server_id: string; readonly name: string | null; readonly relay?: string }
interface Sweep { readonly status: ReadonlyMap<string, PcStatus>; readonly check: () => Promise<void>; readonly checkOne: (serverId: string, where?: "front" | "back") => Promise<void>; readonly stop: () => void }

/** A list of other PCs: its rows, what this device's checks found of each, the ones the account has not heard from lately, and Check again. */
export interface ShellPcsView {
  readonly pcs: readonly ShellPc[];
  readonly status: ReadonlyMap<string, PcStatus>;
  readonly accountOff: ReadonlySet<string>;
  readonly recheck: (serverId: string) => void;
}

const NO_ACCOUNT_PCS: readonly AccountOtherPc[] = [];

/** How long the first sweep waits for the account's PCs: a read that hangs never holds back this device's own pairings. */
export const ACCOUNT_WAIT_MS = 5_000;

/** What the sidebar's list reads and checks with: this device's pairings, the front page's sweep and the key's id. */
export interface ShellPcsDeps {
  readonly store: Pick<ShellDeviceStore, "get" | "list"> & RelayDeviceStore;
  readonly createPcSweep: typeof createPcSweepType;
  readonly keyIdOf: (publicKey: string) => string | null;
}

const loadDeps = async (): Promise<ShellPcsDeps> => {
  const [{ indexedDeviceStore }, { createPcSweep }, { keyIdOf }] = await Promise.all([import("../lib/relay/device.ts"), import("../lib/relay/pcSweep.ts"), import("../lib/relay/shellState.ts")]);
  return { store: indexedDeviceStore, createPcSweep, keyIdOf };
};

/**
 * The pairings a row stands for: finished ones whose key is the one their id names (a mismatch is its own page's to
 * say), never the PC of this page and never one the account merely lists (those are not in this device's store).
 */
export function shellPcRows<T extends { readonly server_id: string; readonly device_id: string | null; readonly server_public_key: string }>(devices: readonly T[], here: string | null, keyIdOf: (publicKey: string) => string | null): T[] {
  return devices.filter((device) => device.server_id !== here && device.device_id !== null && keyIdOf(device.server_public_key) === device.server_id);
}

/**
 * The rows left once the PCs this page's PC already lists (the account's, added through the relay) are its groups
 * above, and the account's PCs it is adding (`accountRows`, SidebarAccountPcs.tsx) are rows of their own there.
 */
export function unlistedShellPcs<T extends { readonly server_id: string }>(pcs: readonly T[], listed: readonly Pick<Machine, "server_id" | "relay" | "view_only">[], accountRows: readonly string[] = []): readonly T[] {
  // A watched PC keeps this device's own link. The own desktop window's roster has already removed
  // view_only for its own_window_drives PCs, so it lists those in the tree instead.
  const ids = new Set([...listed.filter((machine) => machine.view_only !== true).flatMap((machine) => [machine.relay?.server_id, machine.server_id]), ...accountRows]);
  return pcs.some((pc) => ids.has(pc.server_id)) ? pcs.filter((pc) => !ids.has(pc.server_id)) : pcs;
}

/**
 * The sidebar's other PCs: this device's own pairings (`saved`), then the PCs the desktop app's window opens with its
 * own key (`keyed`, account/desktopPcs.ts), leaving out the page's own PC (`here`), a PC shown twice, and what
 * unlistedShellPcs leaves out (a PC the page's PC drives, one being added).
 */
export function otherPcRows<T extends { readonly server_id: string }>(saved: readonly T[], keyed: readonly T[], listed: readonly Pick<Machine, "server_id" | "relay" | "view_only">[], accountRows: readonly string[], here: string | null): T[] {
  const own = unlistedShellPcs(saved, listed, accountRows);
  const byKey = unlistedShellPcs(keyed, listed).filter((pc) => pc.server_id !== here && !own.some((row) => row.server_id === pc.server_id));
  return [...own, ...byKey];
}

/**
 * The other PCs of the hosted app's sidebar: this device's own pairings, then the account's PCs it has no pairing for
 * (`account`, OtherPcs.accountPcs). Each opens on its own page, which connects with the key this device holds for it or
 * with the account's key, as a tap on it in the front page's list did. They are checked by the front page's own sweep
 * (pcSweep.ts: a minute apart across every tab of the app, a few at a time, so the relay never turns a real connection
 * away for them), the account's PCs by the keys and relays their rows carry, and only while the list is in sight
 * (`shown`). `account` is null until the account's PCs were read once: the first sweep waits for them (at most
 * ACCOUNT_WAIT_MS), so it takes them in its minute too. Never the PC of this page, which the page is connecting to. `on`: only the hosted app on a PC's
 * page has such a list.
 */
export function useShellPcs(on: boolean, shown: boolean, load: () => Promise<ShellPcsDeps> = loadDeps, account: readonly AccountOtherPc[] | null = NO_ACCOUNT_PCS): ShellPcsView {
  const [here] = useState(() => serverIdOfPath(window.location.pathname));
  const [saved, setSaved] = useState<readonly ShellPc[]>([]);
  const [ready, setReady] = useState(false);
  const [, redraw] = useState(0);
  const sweep = useRef<Sweep | null>(null);
  const visible = useRef(shown);
  visible.current = shown;
  const forget = useRef<(serverId: string) => Promise<boolean>>(async () => false);
  // a pairing here lists its PC already
  const fromAccount = useMemo(() => (account ?? NO_ACCOUNT_PCS).filter((pc) => pc.server_id !== here && !saved.some((own) => own.server_id === pc.server_id)), [account, saved, here]);
  const accountTargets = useRef<readonly ProbeTarget[]>([]);
  accountTargets.current = fromAccount.map((pc) => ({ server_id: pc.server_id, server_public_key: pc.server_public_key, relay: pc.relay, name: pc.name }));
  useEffect(() => {
    if (!on) return;
    let gone = false;
    void load().then(async ({ store, createPcSweep, keyIdOf }) => {
      const others = { ...store, list: async () => shellPcRows(await store.list(), here, keyIdOf) };
      const devices = await others.list();
      if (gone) return;
      setSaved(devices.map((device) => ({ server_id: device.server_id, name: device.name ?? null, relay: device.relay })));
      sweep.current = createPcSweep(others, { active: () => !gone && visible.current, redraw: () => { if (!gone) redraw((n) => n + 1); } }, { pauseOutOfSight: true, extraTargets: () => accountTargets.current });
      // a PC forgotten in another tab since: its row goes instead of being checked
      forget.current = async (serverId) => {
        if ((await store.get(serverId)) !== undefined || gone) return false;
        setSaved((rows) => rows.filter((row) => row.server_id !== serverId));
        return true;
      };
      setReady(true);
    }).catch((error: unknown) => { console.warn("Ovis: this device's other PCs could not be read", error); });
    return () => { gone = true; sweep.current?.stop(); sweep.current = null; setReady(false); };
  }, [on, load, here]);
  // shown, read, and the account's word in: a sweep, or the next one where this minute's is taken (a PC the account
  // lists since included)
  const accountRead = account !== null;
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!ready || accountRead) return;
    const timer = setTimeout(() => setWaited(true), ACCOUNT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [ready, accountRead]);
  const accountIds = fromAccount.map((pc) => pc.server_id).join(" ");
  useEffect(() => { if (shown && ready && (accountRead || waited)) void sweep.current?.check(); }, [shown, ready, accountRead, waited, accountIds]);
  const accountOff = useMemo(() => new Set(fromAccount.flatMap((pc) => pc.off ? [pc.server_id] : [])), [fromAccount]);
  const pcs = useMemo(() => [...saved, ...fromAccount.map((pc) => ({ server_id: pc.server_id, name: pc.name, relay: pc.relay }))], [saved, fromAccount]);
  return {
    pcs, status: sweep.current?.status ?? new Map(), accountOff,
    recheck: (serverId) => {
      // an account PC has no pairing here to have been forgotten: it is checked by the key and relay its row carries
      if (accountTargets.current.some((pc) => pc.server_id === serverId)) { void sweep.current?.checkOne(serverId); return; }
      void forget.current(serverId).then((forgotten) => { if (!forgotten) void sweep.current?.checkOne(serverId); });
    },
  };
}

/** What a row says of its PC: a re-check keeps what the last one found, so Check again stays where the focus is. */
export function shownOf(status: PcStatus | undefined): PcStatus | undefined {
  return status?.kind === "checking" ? status.previous ?? status : status;
}

/** What a row of `view` says of its PC: this device's check of it and the account's word, as every list says it. */
export function rowReach(view: Pick<ShellPcsView, "status" | "accountOff">, serverId: string): PcReachability {
  return pcReachability({ probe: view.status.get(serverId), accountOff: view.accountOff.has(serverId) });
}

/**
 * The rows: each opens its PC; one that is off (rowReach) reads Off, with Check again, and one no check settled offers
 * Check again alone. One the sidebar could not open as a tree (`failures`, OtherPcs.failures) says why, with Check again,
 * whatever its check found. An account PC this device may not open by the account key (`reasons`, pcOpenability) says that
 * instead, and one whose pairing here never finished offers to forget that pairing (`forget`); a tap on the row still
 * opens its page, which asks to pair again. `tails`: the start of a PC's relay ID by `pc:<server_id>`, where another PC
 * listed has its name (lib/pcNames.ts).
 */
export function ShellPcs({ pcs, status, accountOff, recheck, tails, failures, reasons, forget }: ShellPcsView & {
  readonly tails?: ReadonlyMap<string, string>; readonly failures?: ReadonlyMap<string, RelayFailure>;
  readonly reasons?: ReadonlyMap<string, PcOpenReason>; readonly forget?: (serverId: string) => void;
}) {
  const t = useT();
  if (pcs.length === 0) return null;
  return (
    <ul className="shell-pcs" aria-label={t("Other PCs")}>
      {pcs.map((pc) => {
        const { reach, checking } = rowReach({ status, accountOff }, pc.server_id);
        const off = reach.kind === "off";
        // a first check under way with nothing known yet spins; a re-check keeps what the last one said
        const spinning = checking && reach.kind === "unknown" && reach.reason === "unchecked";
        const name = pc.name ?? t("Unnamed PC");
        // not opened by the account key here, and why: no session is tried for it, so no session failure is its word
        const held = reasons?.get(pc.server_id);
        const holdWhy = held === undefined ? null : pcOpenReasonText(t, held, name);
        // answered its check, but its session failed (no roster in time, turned away): that, not the check, is the row's word
        const failure = off || holdWhy !== null ? undefined : failures?.get(pc.server_id);
        const why = holdWhy ?? (failure === undefined ? null : relayFailureText(t, failure, name));
        // off, a check that settled nothing (the relay could not be reached or turned this device away), or failed: Check again
        const retry = failure !== undefined || (reach.kind !== "on" && !spinning);
        const forgettable = held === "unfinished_pairing" && forget !== undefined;
        return (
          <li key={pc.server_id} className="shell-pc" data-pc-reason={held} data-pc-state={failure !== undefined ? "failed" : reach.kind === "on" ? "on" : off ? "off" : spinning ? "checking" : "unknown"}>
            <a className="shell-pc-open" href={serverScopePath(pc.server_id)}>
              <span className="sidebar-mark" aria-hidden="true"><Monitor /></span>
              <span className="shell-pc-name">{name}</span>
              {tails?.get(`pc:${pc.server_id}`) !== undefined && <span className="machine-kind">· {tails.get(`pc:${pc.server_id}`)}</span>}
              {reach.kind === "on" && why === null && <StatusDot state="ready" size="inline" />}
              {spinning && <StatusDot state="checking" size="inline" />}
            </a>
            {(retry || why !== null) && (
              <span className="shell-pc-off">
                {[
                  off && <span key="off">{t("Off|pc state")}</span>,
                  why !== null && <span key="why" className="shell-pc-reason" title={why.copy}>{why.title}</span>,
                  forgettable && <button key="forget" type="button" className="btn shell-pc-check" data-action="forget-pairing" onClick={() => forget?.(pc.server_id)}>{t("Forget pairing")}</button>,
                  retry && <button key="check" type="button" className="btn shell-pc-check" aria-busy={checking || undefined} onClick={() => recheck(pc.server_id)}>{t("Check again")}</button>,
                ].filter((part) => part !== false).flatMap((part, index) => index === 0 ? [part] : [<span key={`dot-${index}`} aria-hidden="true">·</span>, part])}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
