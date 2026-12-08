import { useEffect, useRef, useState } from "react";
import { Monitor } from "lucide-react";

import "./Machines.css";
import "./SidebarAccountPcs.css";

import type { Machine } from "../../shared/machines.ts";
import { pcAccountStatus } from "../lib/account/join.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore } from "../lib/account/store.ts";
import { apiFetch } from "../lib/api-request-id.ts";
import { fetchRelay } from "../lib/api.ts";
import { CheckOpenAgain, AddBack, usePagePcRow } from "./PagePcs.tsx";
import { StatusDot } from "./StatusDot.tsx";
import { pcWordText } from "./relayPcState.tsx";
import { useT } from "../lib/i18n.ts";
import type { AccountPcEntry } from "../lib/api.ts";
import { serverScopePath } from "../lib/shellMode.ts";
import { pcRemoval, useRemovals } from "../lib/relay/removedPcs.ts";
import { signedInAccount, useAccountPcs, type AccountPcRow as ListedAccountPc, type AccountPcs, type AccountPcsSource } from "../lib/account/useAccountPcs.ts";

/**
 * Signed in to the Ovis account on a PC that is in that account with its relay online: the account's other PCs that
 * are not in this app yet. A ready PC offers Add to this PC, using the same approval as the relay tab's Add. A server
 * may opt back into adding ready PCs automatically, one at a time. Rows still say where each PC is and why a link
 * failed. The approval itself is asked on the account's devices, never here. A PC once added is the sidebar's own
 * group above. A page that is not signed in asks this PC nothing for it.
 */
export function SidebarAccountPcs({ machines, onAdded, onListed, onRows, tails, openable, byKey, source, hidden = false }: { machines: readonly Machine[]; onAdded: (machine: Machine) => void; /** the rows it draws, so the sidebar tells PCs of one name apart across all its rows (lib/pcNames.ts) */ onRows?: (rows: readonly { readonly server_id: string; readonly name: string }[]) => void; /** the start of a row's relay ID by `pc:<server_id>`, where another PC the sidebar lists has its name */ tails?: ReadonlyMap<string, string>; /** the relay IDs of the PCs being added, empty when none are (the hosted app's own list leaves those out) */ onListed?: (serverIds: readonly string[]) => void; /** the PCs this device keeps its own link to (the hosted app's list): a row of one opens it as that link would */ openable?: ReadonlySet<string>; /** the PCs this page reaches by a way of its own (the desktop app's window by its key, desktopPcs.ts; the hosted app's page by this device's pairings and the account key, relay/otherPcs.ts): never added to this PC, which would list them a second time, to watch only */ byKey?: ReadonlySet<string>; source?: AccountPcsSource; /** the sidebar filter is on: the rows step aside, a pairing under way stays */ hidden?: boolean }) {
  const account = useRef<AccountPcsSource | null>(null);
  account.current ??= source ?? signedInAccount();
  const [mine, setMine] = useState<string | null>(null);
  // the sign-in this page keeps, read again when the window comes back (a sign-in finishes on the account's page in
  // another tab)
  const [reads, setReads] = useState(0);
  useEffect(() => {
    // a tab switch fires focus and visibilitychange together: one return is one read
    let away = false;
    const left = () => { away = true; };
    const again = () => {
      if (document.hidden) { away = true; return; }
      if (!away) return;
      away = false;
      setReads((count) => count + 1);
    };
    window.addEventListener("blur", left);
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("blur", left);
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, []);
  useEffect(() => {
    let live = true;
    account.current!.account().then((read) => { if (live) setMine(read); }, () => { if (live) setMine(null); });
    return () => { live = false; };
  }, [reads]);
  if (mine === null) return null;
  // another account is another list from scratch: nothing read for the one before carries over
  return <JoinedAccountPcs key={mine} account={mine} reads={reads} machines={machines} onAdded={onAdded} onListed={onListed} onRows={onRows} tails={tails} openable={openable} byKey={byKey} source={account.current} hidden={hidden} />;
}

/**
 * Signed in to `account`: its PCs once this PC is in that same account with its relay online. Both are read once, and
 * again when the window comes back, never polled: a sidebar adds no request of its own while the window just sits there.
 */
function JoinedAccountPcs({ account, reads, machines, onAdded, onListed, onRows, tails, openable, byKey, source, hidden }: { account: string; reads: number; machines: readonly Machine[]; onAdded: (machine: Machine) => void; onListed?: (serverIds: readonly string[]) => void; onRows: ((rows: readonly { readonly server_id: string; readonly name: string }[]) => void) | undefined; tails: ReadonlyMap<string, string> | undefined; openable: ReadonlySet<string> | undefined; byKey: ReadonlySet<string> | undefined; source: AccountPcsSource; hidden: boolean }) {
  const [joined, setJoined] = useState(false);
  const [autoLink, setAutoLink] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.all([fetchRelay(), pcAccountStatus(apiFetch)]).then(([relay, pc]) => {
      if (!live) return;
      setAutoLink(relay.sidebar_auto_link_account_pcs === true);
      // the relay off or blocked, or this PC in another account, ends the list (and a pairing under way); a relay still
      // reconnecting (a PC waking up) leaves it as it was
      if (relay.blocked !== null || relay.phase === "off" || pc.account !== account) setJoined(false);
      else if (relay.phase === "online") setJoined(true);
    // a read that failed says nothing of the relay or the account: what was known stays, and a pairing under way with it
    }, () => undefined);
    return () => { live = false; };
  }, [account, reads]);
  const accountPcs = useAccountPcs({ machines, source, enabled: joined, expect: account, refresh: reads, onAdded });
  const waiting = accountPcs.pcs?.filter((pc) => accountPcs.added(pc.server_id) === undefined && byKey?.has(pc.server_id) !== true) ?? [];
  // automatic Add runs once per target tuple (key + relay + new_until). A member's Deny is kept in this
  // browser per account, asking PC and PC, across page loads, until the account lists that PC anew; one that failed
  // for a passing reason gets one more try when the window comes back; any other is asked again once the account lists
  // something new. A read of the list that failed changes nothing.
  const targetSig = (pc: ListedAccountPc): string => `${pc.server_public_key}\n${pc.relay}\n${pc.new_until ?? ""}`;
  const [tried, setTried] = useState<ReadonlyMap<string, string>>(new Map());
  const [denials, setDenials] = useState<Readonly<Record<string, string>> | null>();
  const passing = useRef(new Set<string>());
  const retried = useRef(new Set<string>());
  // a Deny is to the PC that asked: the hosted app and the phone app keep one storage for every PC's page
  const asking = machines.find((machine) => machine.kind === "local")?.server_id ?? "";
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
  const declined = (pc: AccountPcEntry & { readonly new_until?: string | null }): boolean => denials?.[declineKey(pc.server_id)] === (pc.new_until ?? "");
  const failure = accountPcs.failure;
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
    const key = declineKey(pc.server_id), listing = pc.new_until ?? "";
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
    setFailures((current) => new Map([...current].filter(([serverId]) => !again.includes(serverId))));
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
  // only a PC being added stands in for this device's own link to it (ShellPcs.tsx): one that is outdated, off,
  // declined or failed leaves that link where it was, so an update never costs a phone the way to a PC it drives
  // a PC removed here is added again only by a press, never by the automatic Add
  const removals = useRemovals();
  const readyToAdd = (pc: ListedAccountPc) => denials != null && tried.get(pc.server_id) !== targetSig(pc) && !declined(pc) && pcRemoval(removals, pc.server_id, account) === undefined;
  const pageRow = usePagePcRow();
  const addable = (pc: ListedAccountPc) => pageRow(pc.server_id, { pc, accountCheck: { state: accountPcs.stateOf(pc.server_id), adding: false }, canAdd: true }).actions.add;
  const adding = waiting.filter((pc) => addable(pc) && (accountPcs.pairing?.server_id === pc.server_id || (autoLink && readyToAdd(pc))));
  const listed = adding.map((pc) => pc.server_id).join("\n");
  useEffect(() => {
    onListed?.(listed === "" ? [] : listed.split("\n"));
    return () => onListed?.([]);
  }, [listed, onListed]);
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
  const next = joined && autoLink && accountPcs.pairing === null ? waiting.find((pc) => addable(pc) && readyToAdd(pc)) : undefined;
  const nextSig = next === undefined ? undefined : targetSig(next);
  useEffect(() => {
    if (next === undefined || nextSig === undefined) return;
    setTried((current) => new Map(current).set(next.server_id, nextSig));
    void accountPcs.add(next);
  }, [next?.server_id, nextSig]);
  // what it draws, told the sidebar once per change of the rows themselves
  const shownRows = JSON.stringify(waiting.map((pc) => ({ server_id: pc.server_id, name: pc.name })));
  useEffect(() => {
    onRows?.(JSON.parse(shownRows) as { server_id: string; name: string }[]);
    return () => onRows?.([]);
  }, [shownRows, onRows]);
  if (waiting.length === 0) return null;
  const add = (pc: ListedAccountPc): void => {
    setTried((current) => new Map(current).set(pc.server_id, targetSig(pc)));
    setFailures((current) => {
      const remaining = new Map(current);
      remaining.delete(pc.server_id);
      return remaining;
    });
    void accountPcs.add(pc);
  };
  return <>{waiting.map((pc) => <AccountPcRow key={pc.server_id} pc={pc} tail={tails?.get(`pc:${pc.server_id}`)} pcs={accountPcs} declined={declined(pc)} failedWith={failures.get(pc.server_id)} hidden={hidden} opens={openable?.has(pc.server_id) === true} onAdd={joined && denials !== undefined && (!autoLink || denials === null) ? () => add(pc) : undefined} />)}</>;
}

/**
 * One PC of the account not in this app yet, as a PC group's header with where it is under it. `opens`: this device keeps
 * its own link to it, which the row stands in for while the PC is added, so its name opens it as that link would.
 */
export function AccountPcRow({ pc, tail, hidden, declined, failedWith, opens, onAdd, pcs: { stateOf, pairing } }: { pc: ListedAccountPc; /** the start of its relay ID, where another PC listed has its name */ tail: string | undefined; hidden: boolean; /** a member declined it, in this browser, for this listing */ declined: boolean; /** why its last add failed, until it is tried anew */ failedWith: string | undefined; opens: boolean; onAdd: (() => void) | undefined; pcs: AccountPcs }) {
  const t = useT();
  const state = stateOf(pc.server_id);
  const adding = pairing?.server_id === pc.server_id;
  const failed = !adding && failedWith !== undefined;
  const refused = !adding && !failed && declined;
  const pageRow = usePagePcRow();
  const row = pageRow(pc.server_id, { pc, accountCheck: { state, adding }, canAdd: onAdd !== undefined && !declined });
  const away = row.dot === "offline" || row.dot === "failed" || row.dot === "needs-you" || failed || refused;
  const words = [pcWordText(row.word, t), failed ? failedWith : refused ? t("Not approved") : undefined].filter(Boolean).join(" · ");
  return (
    <section hidden={hidden && !adding} className={`machine-group account-pc-group${away ? " is-offline" : ""}`} aria-label={t("PC {name}", { name: pc.name })} data-pc-state={row.failure ? row.word : state ?? "checking"}>
      <header className="machine-header">
        <div className="machine-title">
          <span className="sidebar-mark" aria-hidden="true"><Monitor /></span>
          {opens ? <a className="machine-name" title={pc.name} href={serverScopePath(pc.server_id)}>{pc.name}</a>
            : <span className="machine-name" title={pc.name}>{pc.name}</span>}
          {tail !== undefined && <span className="machine-kind">· {tail}</span>}
          {row.dot && <span className="account-pc-dot" title={words}><StatusDot state={row.dot} size="inline" /></span>}
        </div>
      </header>
      <p className={row.retryOpen ? "machine-state" : "machine-state visually-hidden"} role={failed ? "alert" : "status"}>{words}</p>
      {(row.retryOpen || row.actions.add || row.addBack) && <div className="account-pc-line">
        <CheckOpenAgain retry={row.retryOpen} />
        <AddBack run={row.addBack} />
        {row.actions.add && <button type="button" className="btn account-pc-add" disabled={pairing !== null} onClick={onAdd}>{t("Add to this PC")}</button>}
      </div>}
    </section>
  );
}
