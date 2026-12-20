import { Monitor } from "lucide-react";

import "./Machines.css";

import { CheckOpenAgain, AddBack, usePagePcs, type PageAccountRow } from "./PagePcs.tsx";
import { AccountPcDot, machineTitleClass } from "./MachineHeader.tsx";
import { relayFailureText } from "./relayFailureText.ts";
import { pcWordText } from "./relayPcState.tsx";
import { useT } from "../lib/i18n.ts";

interface SidebarAccountProps {
  readonly compact?: boolean | undefined;
  readonly hidden?: boolean;
  readonly tails?: ReadonlyMap<string, string>;
}

/** Account rows not yet open as a live tree in the roster. */
export function SidebarAccountPcs(props: SidebarAccountProps) {
  const { accountCheck, accountPcs } = usePagePcs();
  const t = useT();
  if (!accountCheck || accountPcs.length === 0) return null;
  return <>{accountPcs.map(({ pc, row }) =>
    <AccountPcRow compact={props.compact} key={pc.server_id} row={row} pc={pc} tail={props.tails?.get(`pc:${pc.server_id}`)}
      hidden={props.hidden === true}
      failedWith={row.failure ? relayFailureText(t, row.failure, pc.name).copy : undefined} />)}</>;
}

/** One account-only PC. */
export function AccountPcRow({ pc, row, compact = false, tail, hidden, failedWith }: PageAccountRow & { compact?: boolean | undefined; tail: string | undefined; hidden: boolean; failedWith: string | undefined }) {
  const t = useT();
  const away = row.dot === "offline" || row.dot === "failed" || row.dot === "needs-you" || failedWith !== undefined;
  const word = pcWordText(row.word, t);
  const words = [word, failedWith].filter(Boolean).join(" · ");
  const title = <>
    <span className="sidebar-mark" aria-hidden="true"><Monitor /></span>
    <span className="machine-name min-w-0 truncate" title={pc.name}>{pc.name}</span>
    {tail !== undefined && <span className="machine-kind ml-2 flex-none text-xs font-normal text-text-dim">· {tail}</span>}
    <AccountPcDot dot={row.dot} title={words} />
  </>;
  const details = Boolean(row.retryOpen || row.addBack || failedWith);
  return (
    <section hidden={hidden} className={`machine-group account-pc-group${away ? " is-offline" : ""}${details ? " [&:not([hidden])]:pb-2" : " is-folded"}`} aria-label={t("PC {name}", { name: pc.name })} data-pc-state={row.word}>
      <header className={`machine-header${compact ? " is-compact" : ""} relative flex items-center px-[var(--side-gutter)] select-none [-webkit-touch-callout:none]`}>
        <div className={`${machineTitleClass(compact)} cursor-default`}>{title}</div>
      </header>
      <p className={row.retryOpen ? "machine-state m-0 flex flex-col gap-[calc(var(--hairline)*2)] pt-0 pr-[var(--side-gutter)] pb-2 pl-[var(--machine-indent)] text-xs leading-[var(--lh-tight)]" : "machine-state visually-hidden p-0"} role="status">{word}</p>
      {failedWith && <p className="machine-error m-0 pr-[var(--side-gutter)] pb-2 pl-[var(--machine-indent)] text-xs leading-[var(--lh-base)] wrap-anywhere text-status-blocked select-text" role="alert">{failedWith}</p>}
      {(row.retryOpen || row.addBack) && <div className="account-pc-line flex flex-wrap items-center gap-2 pt-0 pr-[var(--side-gutter)] pb-1 pl-[var(--machine-indent)] text-xs leading-[var(--lh-tight)]">
        <CheckOpenAgain retry={row.retryOpen} />
        <AddBack run={row.addBack} />
      </div>}
    </section>
  );
}
