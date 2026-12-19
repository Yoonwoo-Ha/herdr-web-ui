import { useEffect, useRef, useState } from "react";
import { Monitor } from "lucide-react";

import "./Machines.css";

import { ACCOUNT_SESSION_EVENT, indexedAccountStore } from "../../../../packages/account/store.ts";
import { CheckOpenAgain, AddBack, usePagePcs, type PageAccountRow } from "./PagePcs.tsx";
import type { BrowserPairAction } from "../lib/account/useBrowserPairing.ts";
import { AccountPcDot, BrowserPairButton, BrowserPairStatus, machineTitleClass } from "./MachineHeader.tsx";
import { relayFailureText } from "./relayFailureText.ts";
import { pcWordText } from "./relayPcState.tsx";
import { useT } from "../lib/i18n.ts";
import { pcRemoval, useRemovals } from "../lib/relay/removedPcs.ts";
import type { AccountPcRow as ListedAccountPc, AccountPcs } from "../lib/account/useAccountPcs.ts";

interface SidebarAccountProps {
  readonly compact?: boolean | undefined;
  readonly hidden?: boolean;
  readonly tails?: ReadonlyMap<string, string>;
}

/** Account rows are visible without a relay connection. Only a joined PC can add a ready peer. */
export function SidebarAccountPcs(props: SidebarAccountProps) {
  const page = usePagePcs();
  const { accountCheck, accountPcs } = page;
  const t = useT();
  // A browser opens its own tree. While it is being listed, or if opening failed, never offer a
  // second, permanent server pairing as the retry for a device sign-in.
  if (accountCheck && accountCheck.pcs.browserSignInId !== undefined && !accountCheck.autoLink) {
    return <>{accountPcs.map(({ pc, row }) =>
      <AccountPcRow compact={props.compact} pair={page.pairBrowser(pc.server_id)} key={pc.server_id} row={row} pc={pc} tail={props.tails?.get(`pc:${pc.server_id}`)}
        pcs={accountCheck.pcs} declined={false} hidden={props.hidden === true} onAdd={undefined}
        failedWith={row.failure ? relayFailureText(t, row.failure, pc.name).copy : undefined} />)}</>;
  }
  return accountCheck && <SidebarAccountRows key={accountCheck.account} {...props} check={accountCheck} />;
}

function SidebarAccountRows({ check, hidden = false, tails, compact }: SidebarAccountProps & { check: NonNullable<ReturnType<typeof usePagePcs>["accountCheck"]> }) {
  const { account, asking, reads, source, joined, autoLink, pcs: accountPcs } = check;
  const { accountPcs: waiting } = usePagePcs();
  // automatic Add runs once per target tuple (key + relay + listing time). A member's Deny is kept in this
  // browser per account, asking PC and PC, across page loads, until the account lists that PC anew; one that failed
  // for a passing reason gets one more try when the app comes back into view; any other is asked again once the account lists
  // something new. A read of the list that failed changes nothing.
  const targetSig = (pc: ListedAccountPc): string => `${pc.server_public_key}\n${pc.relay}\n${pc.added_at ?? ""}`;
  const [tried, setTried] = useState<ReadonlyMap<string, string>>(new Map());
  const [denials, setDenials] = useState<Readonly<Record<string, string>> | null>();
  const passing = useRef(new Set<string>());
  const retried = useRef(new Set<string>());
  // a Deny is to the PC that asked: the hosted app and the phone app keep one storage for every PC's page
  const decisions = source.store ?? indexedAccountStore;
  const declineKey = (serverId: string): string => `${account}:${asking}:${serverId}`;
  useEffect(() => {
    let live = true;
    const read = async () => {
      const old: Record<string, string> = {}, prefix = "ovis:declined-pc:";
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);
        if (key?.startsWith(prefix)) old[key.slice(prefix.length)] = window.localStorage.getItem(key) ?? "";
      }
      if (!Object.keys(old).length) return await decisions.get("declined_links") ?? {};
      let result: Readonly<Record<string, string>> = {};
      await decisions.update("declined_links", (current) => result = { ...old, ...current });
      return result;
    };
    void read().then((rows) => { if (live) setDenials(rows); }, () => { if (live) setDenials(null); });
    return () => { live = false; };
  }, [decisions, reads]);
  const declined = (pc: PageAccountRow["pc"]): boolean => denials?.[declineKey(pc.server_id)] === (pc.added_at ?? "");
  const failure = joined ? accountPcs.failure : null;
  // each PC's own failure, kept while the next PC is added (the pairing keeps the last one alone), until it is tried anew
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (failure !== null) setFailures((current) => new Map(current).set(failure.server_id, failure.message));
  }, [failure]);
  useEffect(() => {
    if (failure?.code === undefined) return;
    if (failure.code !== "account_pc_declined") {
      if (!retried.current.has(failure.server_id)) passing.current.add(failure.server_id);
      return;
    }
    const pc = accountPcs.pcs?.find((entry) => entry.server_id === failure.server_id);
    if (pc === undefined) return;
    const key = declineKey(pc.server_id), listing = pc.added_at ?? "";
    setDenials((current) => (current == null ? current : { ...current, [key]: listing }));
    void decisions.update("declined_links", (current) => ({ ...current, [key]: listing })).catch(() => setDenials(null));
  }, [failure]);
  // a PC asked nothing because this page was not signed in to the account says so only until it is again: a sign-in
  // written in this window, or the window coming back, reads it, and the PC gets its turn
  const signedOut = useRef(new Set<string>());
  const [signIns, noteSignIn] = useState(0);
  // the PCs tried again right as their failure came, since the last sign-in written or return of the window: each is
  // tried so once (a sign-in that finished as the failure came), and then only by the next of those
  const triedOnFailure = useRef(new Set<string>());
  useEffect(() => {
    if (failure?.signIn !== true) return;
    signedOut.current.add(failure.server_id);
    if (triedOnFailure.current.has(failure.server_id)) return;
    triedOnFailure.current.add(failure.server_id);
    noteSignIn((count) => count + 1);
  }, [failure]);
  useEffect(() => {
    const again = () => { triedOnFailure.current.clear(); noteSignIn((count) => count + 1); };
    window.addEventListener(ACCOUNT_SESSION_EVENT, again);
    return () => window.removeEventListener(ACCOUNT_SESSION_EVENT, again);
  }, []);
  useEffect(() => { triedOnFailure.current.clear(); }, [reads]);
  useEffect(() => {
    if (signedOut.current.size === 0) return;
    let live = true;
    source.account().then((read) => {
      if (!live || read !== account) return;
      const back = [...signedOut.current];
      signedOut.current.clear();
      setTried((current) => new Map([...current].filter(([serverId]) => !back.includes(serverId))));
      setFailures((current) => new Map([...current].filter(([serverId]) => !back.includes(serverId))));
    }, () => undefined);
    return () => { live = false; };
  }, [signIns, reads]);
  useEffect(() => {
    if (passing.current.size === 0) return;
    const again = [...passing.current];
    passing.current.clear();
    for (const serverId of again) retried.current.add(serverId);
    setTried((current) => new Map([...current].filter(([serverId]) => !again.includes(serverId))));
  }, [reads]);
  // Track the exact listing (including empty `""` vs unread `null`) so removing and re-adding the only PC with the
  // same tuple still resets `tried` and `failures` and retries Add once any prior pairing settles.
  const listing = accountPcs.pcs === null ? null : accountPcs.pcs.map((pc) => `${pc.server_id}:${targetSig(pc)}`).join("\n");
  const lastListing = useRef<string | null>(null);
  useEffect(() => {
    if (listing === null || listing === lastListing.current) return;
    lastListing.current = listing;
    retried.current.clear();
    setTried(new Map());
    setFailures(new Map());
  }, [listing]);
  // the relay back on after it was off is a new look at every PC but a declined one, as a new listing is
  const wasJoined = useRef(false);
  useEffect(() => {
    if (joined && !wasJoined.current && lastListing.current !== null && lastListing.current !== "") {
      retried.current.clear();
      setTried(new Map());
      setFailures(new Map());
    }
    wasJoined.current = joined;
  }, [joined]);
  // a PC removed here is added again only by a press, never by the automatic Add
  const removals = useRemovals();
  const readyToAdd = (pc: ListedAccountPc) => denials != null && tried.get(pc.server_id) !== targetSig(pc) && !declined(pc) && pcRemoval(removals, pc.server_id, account) === undefined;
  // A PC deferred back to Checking… (e.g. startAccountPc hit the server's probe window) was neither added nor failed:
  // clear its `tried` mark so automatic mode can retry Add once its deferred check confirms it is ready again.
  useEffect(() => {
    setTried((current) => {
      let release = false;
      for (const [id] of current) {
        if (accountPcs.stateOf(id) === undefined && !failures.has(id) && accountPcs.pairing?.server_id !== id) {
          release = true;
          break;
        }
      }
      if (!release) return current;
      return new Map([...current].filter(([id]) => accountPcs.stateOf(id) !== undefined || failures.has(id) || accountPcs.pairing?.server_id === id));
    });
  }, [accountPcs, failures]);
  const add = (pc: ListedAccountPc): void => {
    setTried((current) => new Map(current).set(pc.server_id, targetSig(pc)));
    setFailures((current) => {
      if (!current.has(pc.server_id)) return current;
      const remaining = new Map(current);
      remaining.delete(pc.server_id);
      return remaining;
    });
    void accountPcs.add(pc);
  };
  const next = joined && autoLink && accountPcs.pairing === null ? waiting.flatMap(({ pc, row }) => row.actions.add && "server_public_key" in pc && readyToAdd(pc) ? [pc] : [])[0] : undefined;
  const nextSig = next === undefined ? undefined : targetSig(next);
  useEffect(() => {
    if (next !== undefined) add(next);
  }, [next?.server_id, nextSig]);
  if (waiting.length === 0) return null;
  return <>{waiting.map(({ pc, row }) => <AccountPcRow compact={compact} row={row} key={pc.server_id} pc={pc} tail={tails?.get(`pc:${pc.server_id}`)} pcs={accountPcs} declined={joined && declined(pc)} failedWith={joined ? failures.get(pc.server_id) : undefined} hidden={hidden} onAdd={joined && "server_public_key" in pc && denials !== undefined && (!autoLink || denials === null) ? () => add(pc) : undefined} />)}</>;
}

/** One account-only PC. Adding it is a sidebar action, not a different state word. */
export function AccountPcRow({ pc, row, compact = false, pair, tail, hidden, declined, failedWith, onAdd, pcs: { stateOf, pairing } }: PageAccountRow & { compact?: boolean | undefined; pair?: BrowserPairAction | undefined; tail: string | undefined; hidden: boolean; declined: boolean; failedWith: string | undefined; onAdd: (() => void) | undefined; pcs: AccountPcs }) {
  const t = useT();
  const state = stateOf(pc.server_id);
  const adding = pairing?.server_id === pc.server_id;
  const addError = adding ? undefined : failedWith ?? (declined ? t("Not approved") : undefined);
  const canAdd = row.actions.add && onAdd !== undefined && !declined;
  const away = row.dot === "offline" || row.dot === "failed" || row.dot === "needs-you" || addError !== undefined;
  const word = pcWordText(row.word, t);
  const words = [word, addError].filter(Boolean).join(" · ");
  const title = <>
    <span className="sidebar-mark" aria-hidden="true"><Monitor /></span>
    <span className="machine-name min-w-0 truncate" title={pc.name}>{pc.name}</span>
    {tail !== undefined && <span className="machine-kind ml-2 flex-none text-xs font-normal text-text-dim">· {tail}</span>}
    <AccountPcDot dot={row.dot} title={words} />
  </>;
  const details = !pair && (row.retryOpen || row.addBack || addError || canAdd);
  return (
    <section hidden={hidden && !adding} className={`machine-group account-pc-group${away ? " is-offline" : ""}${details ? " [&:not([hidden])]:pb-2" : " is-folded"}`} aria-label={t("PC {name}", { name: pc.name })} data-pc-state={row.failure ? row.word : state ?? row.word}>
      <header className={`machine-header${compact ? " is-compact" : ""} relative flex items-center px-[var(--side-gutter)] select-none [-webkit-touch-callout:none]`}>
        {pair ? <BrowserPairButton pair={pair} name={pc.name} className={machineTitleClass(compact)}>{title}</BrowserPairButton>
          : <div className={`${machineTitleClass(compact)} cursor-default`}>{title}</div>}
      </header>
      {pair && <BrowserPairStatus pair={pair} name={pc.name} />}
      <p className={!pair && row.retryOpen ? "machine-state m-0 flex flex-col gap-[calc(var(--hairline)*2)] pt-0 pr-[var(--side-gutter)] pb-2 pl-[var(--machine-indent)] text-xs leading-[var(--lh-tight)]" : "machine-state visually-hidden p-0"} role="status">{word}</p>
      {!pair && addError && <p className="machine-error m-0 pr-[var(--side-gutter)] pb-2 pl-[var(--machine-indent)] text-xs leading-[var(--lh-base)] wrap-anywhere text-status-blocked select-text" role={failedWith !== undefined ? "alert" : "status"}>{addError}</p>}
      {!pair && (row.retryOpen || canAdd || row.addBack) && <div className="account-pc-line flex flex-wrap items-center gap-2 pt-0 pr-[var(--side-gutter)] pb-1 pl-[var(--machine-indent)] text-xs leading-[var(--lh-tight)]">
        <CheckOpenAgain retry={row.retryOpen} />
        <AddBack run={row.addBack} />
        {canAdd && <button type="button" className="btn account-pc-add [@media(pointer:coarse)]:min-h-[var(--touch-target)]" disabled={pairing !== null} onClick={onAdd}>{t("Add to this PC")}</button>}
      </div>}
    </section>
  );
}
