import "./ShellPcs.css";

import { useEffect, useRef, useState } from "react";
import { Monitor } from "lucide-react";

import type { Machine } from "../../shared/machines.ts";
import { useT } from "../lib/i18n.ts";
import { serverIdOfPath, serverScopePath } from "../lib/shellMode.ts";
import type { PcStatus } from "../lib/relay/pcStatus.ts";
import type { RelayDeviceStore, ShellDeviceStore } from "../lib/relay/device.ts";
import type { createPcSweep as createPcSweepType } from "../lib/relay/pcSweep.ts";
import { StatusDot } from "./StatusDot.tsx";

/** `account`: one of the account's PCs this device has no pairing for (relay/otherPcs.ts AccountOtherPc), which no check of this device's runs for */
interface ShellPc { readonly server_id: string; readonly name: string | null; readonly relay?: string; readonly account?: true }
interface Sweep { readonly status: ReadonlyMap<string, PcStatus>; readonly check: () => Promise<void>; readonly checkOne: (serverId: string) => Promise<void>; readonly stop: () => void }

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
 * The other PCs this device is paired with, for the hosted app's sidebar: each opens on its own page, which connects
 * with the key this device holds for it, as a tap on it in the front page's list did. They are checked by the front
 * page's own sweep (pcSweep.ts: a minute apart across every tab of the app, a few at a time, so the relay never turns a
 * real connection away for them), and only while the list is in sight (`shown`). `on`: only the hosted app on a PC's
 * page has such a list.
 */
export function useShellPcs(on: boolean, shown: boolean, load: () => Promise<ShellPcsDeps> = loadDeps): { readonly pcs: readonly ShellPc[]; readonly status: ReadonlyMap<string, PcStatus>; readonly recheck: (serverId: string) => void } {
  const [pcs, setPcs] = useState<readonly ShellPc[]>([]);
  const [, redraw] = useState(0);
  const sweep = useRef<Sweep | null>(null);
  const visible = useRef(shown);
  visible.current = shown;
  const forget = useRef<(serverId: string) => Promise<boolean>>(async () => false);
  useEffect(() => {
    if (!on) return;
    let gone = false;
    const here = serverIdOfPath(window.location.pathname);
    void load().then(async ({ store, createPcSweep, keyIdOf }) => {
      const others = { ...store, list: async () => shellPcRows(await store.list(), here, keyIdOf) };
      const devices = await others.list();
      if (gone) return;
      setPcs(devices.map((device) => ({ server_id: device.server_id, name: device.name ?? null, relay: device.relay })));
      sweep.current = createPcSweep(others, { active: () => !gone && visible.current, redraw: () => { if (!gone) redraw((n) => n + 1); } }, { pauseOutOfSight: true });
      // a PC forgotten in another tab since: its row goes instead of being checked
      forget.current = async (serverId) => {
        if ((await store.get(serverId)) !== undefined || gone) return false;
        setPcs((rows) => rows.filter((row) => row.server_id !== serverId));
        return true;
      };
      if (visible.current) void sweep.current.check();
    }).catch((error: unknown) => { console.warn("Ovis: this device's other PCs could not be read", error); });
    return () => { gone = true; sweep.current?.stop(); sweep.current = null; };
  }, [on, load]);
  useEffect(() => { if (shown) void sweep.current?.check(); }, [shown]);
  return {
    pcs, status: sweep.current?.status ?? new Map(),
    recheck: (serverId) => { void forget.current(serverId).then((forgotten) => { if (!forgotten) void sweep.current?.checkOne(serverId); }); },
  };
}

/** What a row says of its PC: a re-check keeps what the last one found, so Check again stays where the focus is. */
export function shownOf(status: PcStatus | undefined): PcStatus | undefined {
  return status?.kind === "checking" ? status.previous ?? status : status;
}

export function shellPcOff(status: PcStatus | undefined): boolean {
  const shown = shownOf(status);
  return shown?.kind === "offline" && shown.reason === "pc";
}

/** The rows: each opens its PC; one the relay found with nobody there reads Off, with Check again, and one no check settled offers Check again alone. */
/** `tails`: the start of a PC's relay ID by `pc:<server_id>`, where another PC listed has its name (lib/pcNames.ts) */
export function ShellPcs({ pcs, status, recheck, tails }: ReturnType<typeof useShellPcs> & { readonly tails?: ReadonlyMap<string, string> }) {
  const t = useT();
  if (pcs.length === 0) return null;
  return (
    <ul className="shell-pcs" aria-label={t("Other PCs")}>
      {pcs.map((pc) => {
        const now = status.get(pc.server_id), shown = shownOf(now);
        const off = shellPcOff(now);
        // a check that settled nothing (the relay could not be reached or turned this device away, which the sweep keeps
        // no finding for) or none yet: Check again, without calling the PC off. The account's word on a PC is read again
        // with the account, not checked here
        const retry = pc.account !== true && (shown === undefined || shown.kind === "offline");
        const name = pc.name ?? t("Unnamed PC");
        return (
          <li key={pc.server_id} className="shell-pc" data-pc-state={shown?.kind === "answered" ? "on" : off ? "off" : shown?.kind === "checking" ? "checking" : "unknown"}>
            <a className="shell-pc-open" href={serverScopePath(pc.server_id)}>
              <span className="sidebar-mark" aria-hidden="true"><Monitor /></span>
              <span className="shell-pc-name">{name}</span>
              {tails?.get(`pc:${pc.server_id}`) !== undefined && <span className="machine-kind">· {tails.get(`pc:${pc.server_id}`)}</span>}
              {shown?.kind === "answered" && <StatusDot state="ready" size="inline" />}
              {shown?.kind === "checking" && <StatusDot state="checking" size="inline" />}
            </a>
            {/* in the off fold an account PC is only its muted name: Off is for a screen reader, the fold says it */}
            {(retry || off) && (
              <span className={retry ? "shell-pc-off" : "visually-hidden"}>
                {off && <span>{t("Off|pc state")}</span>}
                {off && retry && <span aria-hidden="true">·</span>}
                {retry && <button type="button" className="btn shell-pc-check" aria-busy={now?.kind === "checking" || undefined} onClick={() => recheck(pc.server_id)}>{t("Check again")}</button>}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
