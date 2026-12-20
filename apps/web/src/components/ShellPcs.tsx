import { useEffect, useMemo, useRef, useState } from "react";
import { Monitor } from "lucide-react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import { useT } from "../lib/i18n.ts";
import { serverIdOfPath, serverScopePath } from "../lib/shellMode.ts";
import type { AccountOtherPc } from "../lib/relay/otherPcs.ts";
import type { AccountPcState } from "@ovis/sdk/host";
import { accountRowFacts, pcRow, sameMachine, type PcRow } from "../lib/relay/pcRow.ts";
import { pcOpenOrder } from "../lib/relay/pcHub.ts";
import type { PcStatus, ProbeTarget } from "../lib/relay/pcStatus.ts";
import type { RelayDeviceStore, ShellDeviceStore } from "../lib/relay/device.ts";
import type { createPcSweep as createPcSweepType } from "../lib/relay/pcSweep.ts";
import type { PcOpenReason } from "../lib/relay/pcPick.ts";
import type { RelayFailure } from "../lib/relay/shellState.ts";
import { removedPairingPcs, useRemovals } from "../lib/relay/removedPcs.ts";
import { pcOpenReasonText } from "./pcOpenReasonText.ts";
import { pcRemovalReason, pcWordText } from "./relayPcState.tsx";
import { relayFailureText } from "./relayFailureText.ts";
import { StatusDot } from "./StatusDot.tsx";

interface ShellPc { readonly server_id: string; readonly name: string | null; readonly relay?: string; readonly lastSeenAt?: string | null }
type Sweep = Pick<ReturnType<typeof createPcSweepType>, "status" | "display" | "check" | "checkOne" | "stop">;

/** A list of other PCs: its rows, what this device's checks found of each, the ones the account has not heard from lately, and Check again. */
export interface ShellPcsView {
  readonly pcs: readonly ShellPc[];
  /** what each row says of its PC: this page's checks, and what another page of this browser found lately (pcSweep display) */
  readonly status: ReadonlyMap<string, PcStatus>;
  /** this page's own checks only: what decides whether a PC is offered as a tree (OtherPcs.setCandidates) */
  readonly found: ReadonlyMap<string, PcStatus>;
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

/** Links this device still needs after the roster's driveable trees are listed. */
export function unlistedShellPcs<T extends { readonly server_id: string }>(pcs: readonly T[], listed: readonly Pick<Machine, "server_id" | "relay" | "view_only">[]): readonly T[] {
  // A watched PC keeps this device's own link. The own desktop window's roster has already removed
  // view_only for its own_window_drives PCs, so it lists those in the tree instead.
  const ids = new Set(listed.filter((machine) => machine.view_only !== true).flatMap((machine) => [machine.relay?.server_id, machine.server_id]));
  return pcs.some((pc) => ids.has(pc.server_id)) ? pcs.filter((pc) => !ids.has(pc.server_id)) : pcs;
}

/**
 * The sidebar's other PCs: this device's own pairings (`saved`), then the PCs the desktop app's window opens with its
 * own key (`keyed`, account/desktopPcs.ts), leaving out the page's own PC (`here`), a PC shown twice, and what
 * unlistedShellPcs leaves out (a PC the page's PC drives).
 */
export function otherPcRows<T extends { readonly server_id: string }>(saved: readonly T[], keyed: readonly T[], listed: readonly Pick<Machine, "server_id" | "relay" | "view_only">[], here: string | null): T[] {
  const own = unlistedShellPcs(saved, listed);
  return pcOpenOrder(own, unlistedShellPcs(keyed, listed).filter((pc) => pc.server_id !== here));
}

/**
 * The other PCs of the hosted app's sidebar: this device's own pairings (and the PCs that removed it, whose pairing is
 * forgotten: removedPairingPcs), then the account's PCs it has no pairing for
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
  // a PC that removed this device and whose pairing that forgot: still listed, as a link row that says Removed
  const removals = useRemovals();
  const gone = useMemo(() => on ? removedPairingPcs(removals, (id) => id === here || saved.some((row) => row.server_id === id)).map((pc): ShellPc => ({ server_id: pc.server_id, name: pc.name })) : [], [on, removals, saved, here]);
  // a pairing here lists its PC already
  const pcs = useMemo(() => pcOpenOrder([...saved, ...gone], (account ?? NO_ACCOUNT_PCS).filter((pc) => pc.server_id !== here)), [account, saved, gone, here]);
  const fromAccount = useMemo(() => pcs.filter((pc): pc is AccountOtherPc => "server_public_key" in pc), [pcs]);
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
  return {
    pcs, status: sweep.current?.display ?? new Map(), found: sweep.current?.status ?? new Map(), accountOff,
    recheck: (serverId) => {
      // an account PC has no pairing here to have been forgotten: it is checked by the key and relay its row carries
      if (accountTargets.current.some((pc) => pc.server_id === serverId)) { void sweep.current?.checkOne(serverId); return; }
      void forget.current(serverId).then((forgotten) => { if (!forgotten) void sweep.current?.checkOne(serverId); });
    },
  };
}

/** What a row of `view` says of its PC: this device's check of it and the account's word, as every list says it. */
export function rowReach(view: Pick<ShellPcsView, "status" | "accountOff"> & { readonly removed?: ((serverId: string) => boolean) | undefined; readonly removedBy?: ((serverId: string) => "account" | undefined) | undefined; readonly awaitingRegistration?: ReadonlySet<string> | undefined; readonly accountAnswers?: ReadonlyMap<string, AccountPcState> | undefined; readonly reached?: ReadonlySet<string> | undefined; readonly accountRowOf?: ((serverId: string) => PcRow | undefined) | undefined }, shown: Pick<ShellPc, "server_id" | "lastSeenAt">, failure?: RelayFailure, openReason?: PcOpenReason): PcRow {
  const serverId = shown.server_id;
  const own = pcRow({ probe: view.status.get(serverId), accountAnswer: view.accountAnswers?.get(serverId), pc: accountRowFacts(view.accountOff, shown), failure, openReason, awaitingRegistration: view.awaitingRegistration?.has(serverId), canRecheck: true, removed: view.removed?.(serverId) === true, removedBy: view.removedBy?.(serverId), reached: view.reached?.has(serverId) });
  // a link row is this page's own check of an account PC, which that PC's account row already holds: no route of its own
  const same = sameMachine(own, view.accountRowOf?.(serverId));
  return same.route === undefined ? same : { ...same, route: undefined };
}

/**
 * The rows: each opens its PC; one that is off (rowReach) reads Off, with Check again, and one no check settled offers
 * Check again alone. One the sidebar could not open as a tree (`failures`, OtherPcs.failures) says why, with Check again,
 * whatever its check found. An account PC this device may not open by the account key (`reasons`, pcOpenability) says that
 * instead; a tap on the row still opens its page. `tails`: the start of a PC's relay ID by `pc:<server_id>`, where another PC
 * listed has its name (lib/pcNames.ts).
 */
export function ShellPcs({ pcs, status, accountOff, accountAnswers, recheck, tails, failures, reasons, removed, removedBy, addBack, awaitingRegistration, reached, accountRowOf }: Omit<ShellPcsView, "found"> & {
  readonly awaitingRegistration?: ReadonlySet<string> | undefined;
  /** what the page's account check found of a PC (PagePcs `accountAnswers`) */
  readonly accountAnswers?: ReadonlyMap<string, AccountPcState>;
  /** the PCs another PC of the account reaches live now (PagePcs `reached`) */
  readonly reached?: ReadonlySet<string> | undefined;
  /** the account's row of a PC of the account, which a link row of it says (sameMachine) */
  readonly accountRowOf?: ((serverId: string) => PcRow | undefined) | undefined;
  readonly tails?: ReadonlyMap<string, string>; readonly failures?: ReadonlyMap<string, RelayFailure>;
  readonly reasons?: ReadonlyMap<string, PcOpenReason>; readonly removed?: (serverId: string) => boolean;
  readonly removedBy?: (serverId: string) => "account" | undefined;
  /** a PC removed here: its Add back (PagePcs.addBack) */
  readonly addBack?: (serverId: string) => (() => void) | undefined;
}) {
  const t = useT();
  if (pcs.length === 0) return null;
  return (
    <ul className="shell-pcs mt-2 mb-0 list-none p-0" aria-label={t("Other PCs")}>
      {pcs.map((pc) => {
        const held = reasons?.get(pc.server_id);
        const row = rowReach({ status, accountOff, accountAnswers, removed, removedBy, awaitingRegistration, reached, accountRowOf }, pc, failures?.get(pc.server_id), held);
        const { word, dot, checking, actions, failure } = row;
        const name = pc.name ?? t("Unnamed PC");
        const text = pcWordText(word, t);
        const removal = pcRemovalReason(row, t);
        const why = held !== undefined ? pcOpenReasonText(t, held, name) : failure ? relayFailureText(t, failure, name) : removal === null ? null : { title: removal, copy: removal };
        return (
          <li key={pc.server_id} className="shell-pc group flex min-h-[var(--side-row)] flex-wrap items-center gap-2 px-[var(--side-gutter)] text-sm" data-pc-reason={held} data-pc-state={word}>
            <a className="shell-pc-open flex min-h-[var(--touch-target)] min-w-0 flex-auto items-center font-semibold text-text-strong no-underline group-data-[pc-state=off]:font-normal group-data-[pc-state=off]:text-text-dim [&>.shell-pc-name~:not(.machine-kind)]:ms-2" href={serverScopePath(pc.server_id)}>
              <span className="sidebar-mark" aria-hidden="true"><Monitor /></span>
              <span className="shell-pc-name min-w-0 truncate">{name}</span>
              {tails?.get(`pc:${pc.server_id}`) !== undefined && <span className="machine-kind ml-2 flex-none text-xs font-normal text-text-dim">· {tails.get(`pc:${pc.server_id}`)}</span>}
              {dot && why === null && <StatusDot state={dot} size="inline" />}
            </a>
            <span className="shell-pc-off ms-auto flex flex-none items-center gap-1 text-sm text-text-dim group-data-[pc-state=failed]:min-w-0 group-data-[pc-state=failed]:flex-[0_1_auto] group-data-[pc-state=removed]:min-w-0 group-data-[pc-state=removed]:flex-[0_1_auto]">
              {why?.title !== text && <span>{text}</span>}
              {why !== null && why.title !== text && <span aria-hidden="true">·</span>}
              {why !== null && <span className="shell-pc-reason min-w-0 truncate" title={why.copy}>{why.title}</span>}
              {actions.recheck && <button type="button" className="btn shell-pc-check min-h-[var(--control-h)] pointer-coarse:min-h-[var(--touch-target)] px-3 text-sm" aria-busy={checking || undefined} onClick={() => recheck(pc.server_id)}>{t("Check again")}</button>}
              {word === "removed" && addBack?.(pc.server_id) !== undefined && <button type="button" className="btn shell-pc-check min-h-[var(--control-h)] pointer-coarse:min-h-[var(--touch-target)] px-3 text-sm" onClick={addBack(pc.server_id)}>{t("Add back")}</button>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
