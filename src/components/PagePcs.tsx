import { createContext, useContext, useState, type ReactNode } from "react";
import type { DesktopKeyPcs } from "../lib/account/desktopPcs.ts";
import { currentOtherPcs, useAccountOtherPcs, useAccountPcsSettled, useOtherPcFailures, type AccountOtherPc, type OtherPcs } from "../lib/relay/otherPcs.ts";
import { pcRow, type PcRow, type PcRowFacts } from "../lib/relay/pcRow.ts";
import type { PcOpenReason } from "../lib/relay/pcOpenability.ts";
import type { RelayFailure } from "../lib/relay/shellState.ts";
import { serverIdOfPath, shellMode } from "../lib/shellMode.ts";
import { useShellPcs, type ShellPcsView } from "./ShellPcs.tsx";
import { useT } from "../lib/i18n.ts";

interface PagePcsView extends Pick<ShellPcsView, "status" | "accountOff" | "recheck"> {
  readonly relayPage: boolean;
  readonly desktop?: DesktopKeyPcs | undefined;
  readonly others: OtherPcs | null;
  readonly account: readonly AccountOtherPc[];
  readonly hosted: ShellPcsView;
  readonly failures: ReadonlyMap<string, RelayFailure>;
  readonly reasons: ReadonlyMap<string, PcOpenReason>;
  /** a device that only watches: it may read why a PC failed, and is offered no retry of it anywhere */
  readonly watching: boolean;
}
const empty: ShellPcsView = { pcs: [], status: new Map(), accountOff: new Set(), recheck: () => {} };
const PageContext = createContext<PagePcsView>({ ...empty, relayPage: false, hosted: empty, others: null, account: [], failures: new Map(), reasons: new Map(), watching: false });

/** The PC page's existing owners. Settings and the sidebar share one sweep and retry the session that actually failed. */
export function PagePcs({ desktop, shown, watching = false, children }: { desktop?: DesktopKeyPcs | undefined; shown: boolean; watching?: boolean; children: ReactNode }) {
  const [relayPage] = useState(() => shellMode() === "relay" && serverIdOfPath(window.location.pathname) !== null);
  const [others] = useState(() => relayPage ? currentOtherPcs() : null);
  const account = useAccountOtherPcs(others, shown);
  const settled = useAccountPcsSettled(others);
  const hosted = useShellPcs(relayPage, shown, undefined, settled ? account : null);
  const hostedFailures = useOtherPcFailures(others);
  const failures = new Map([...(desktop?.failures ?? []), ...hostedFailures]);
  const reasons = new Map(account.flatMap(pc => pc.reason === undefined ? [] : [[pc.server_id, pc.reason] as const]));
  const recheck = (id: string) => {
    if (!hostedFailures.has(id) && desktop && (desktop.failures.has(id) || desktop.pcs.some(pc => pc.server_id === id))) { desktop.recheck(id); return; }
    others?.retry(id);
    hosted.recheck(id);
  };
  return <PageContext.Provider value={{ desktop, relayPage, others, account, hosted, failures, reasons, recheck, watching,
    status: new Map([...(desktop?.status ?? []), ...hosted.status]), accountOff: new Set([...(desktop?.accountOff ?? []), ...hosted.accountOff]) }}>{children}</PageContext.Provider>;
}

export const usePagePcs = () => useContext(PageContext);

/** Only import another list's observation when this page owns a failed open for this exact relay ID. */
export function usePagePcRow() {
  const page = usePagePcs();
  return (id: string | undefined, facts: PcRowFacts): PcRow & { retryOpen?: () => void } => {
    const failure = id === undefined ? undefined : page.failures.get(id);
    if (id === undefined || failure === undefined) return pcRow(facts);
    const row = pcRow({ ...facts, probe: page.status.get(id) ?? facts.probe, openReason: page.reasons.get(id), failure, canRecheck: !page.watching && (facts.canRecheck ?? true) });
    return !page.reasons.has(id) && row.actions.recheck ? { ...row, retryOpen: () => page.recheck(id) } : row;
  };
}

export function CheckOpenAgain({ retry }: { retry: (() => void) | undefined }) {
  const t = useT();
  return retry ? <button type="button" className="btn shell-pc-check" onClick={retry}>{t("Check again")}</button> : null;
}
