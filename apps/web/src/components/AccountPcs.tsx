import "./RelayShell.css";
import "./AccountPcs.css";

import { useEffect, useEffectEvent, useState } from "react";
import { ChevronRight } from "lucide-react";

import { PROVIDER_NAMES } from "../lib/account/providerNames.ts";
import { ACCOUNT_PCS_CHANGED_EVENT, type MyPc } from "../../../../next/bridge/lib/account/myPcs.ts";
import type { AccountService } from "../../../../packages/account/service.ts";
import { SignedOutError } from "../../../../packages/account/service-wire.ts";
import type { AccountProvider, AccountSession } from "../../../../packages/account/store.ts";
import { useT } from "../lib/i18n.ts";
import { nameTails } from "../../../../next/bridge/lib/pcNames.ts";
import { pcRow, type PcRow } from "../lib/relay/pcRow.ts";
import type { PcStatus } from "../../../../next/bridge/lib/relay/pcStatus.ts";
import { serverScopePath } from "../../../../next/bridge/lib/shellMode.ts";
import { ConnectionLine } from "./ConnectionLine.tsx";
import { CheckOpenAgain, AddBack, usePagePcRow, type PageAccountRow } from "./PagePcs.tsx";
import { outOfReachReason, pcWordText } from "./relayPcState.tsx";
import { StatusDot } from "./StatusDot.tsx";
import { badgeClasses } from "./ui/Badge.tsx";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";

/**
 * The providers' own marks, as their brand rules ask for a sign-in button: GitHub's and Apple's in
 * one colour (currentColor), Google's "G" always in its four colours, never recoloured.
 */
export function ProviderMark({ provider }: { readonly provider: AccountProvider }) {
  if (provider === "google") {
    return (
      <svg className="account-provider-mark size-[var(--icon-size)] flex-none" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
      </svg>
    );
  }
  return provider === "github" ? (
    <svg className="account-provider-mark size-[var(--icon-size)] flex-none" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  ) : (
    <svg className="account-provider-mark size-[var(--icon-size)] flex-none" viewBox="0 0 17 20" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M14.04 10.63c-.02-2.33 1.9-3.45 1.99-3.5-1.08-1.59-2.77-1.8-3.37-1.83-1.43-.15-2.8.85-3.53.85-.73 0-1.85-.83-3.05-.81-1.57.02-3.02.92-3.83 2.33-1.63 2.83-.42 7.02 1.17 9.32.78 1.13 1.7 2.39 2.91 2.35 1.17-.05 1.61-.76 3.02-.76 1.41 0 1.81.76 3.04.73 1.26-.02 2.05-1.14 2.82-2.28.89-1.31 1.25-2.58 1.27-2.64-.03-.01-2.43-.93-2.45-3.69ZM11.73 3.79c.64-.78 1.08-1.86.96-2.94-.93.04-2.06.62-2.72 1.4-.6.69-1.12 1.79-.98 2.85 1.04.08 2.1-.53 2.74-1.31Z" />
    </svg>
  );
}

const PROVIDERS: readonly AccountProvider[] = ["github", "google", "apple"];

function providerLabel(provider: AccountProvider, t: ReturnType<typeof useT>): string {
  switch (provider) {
    case "github": return t("Continue with GitHub");
    case "google": return t("Continue with Google");
    case "apple": return t("Continue with Apple");
  }
}

export function AccountSignIn({
  onSignIn,
  error,
  notice = null,
  providers = ["github"],
  busy = false,
  busyProvider = null,
  failedProvider = null,
  nameOnly = false,
}: {
  readonly onSignIn: (provider: AccountProvider) => void;
  readonly error: string | null;
  readonly notice?: string | null;
  readonly providers?: readonly AccountProvider[];
  readonly busy?: boolean;
  readonly busyProvider?: AccountProvider | null;
  readonly failedProvider?: AccountProvider | null;
  /** each button names only its provider ("GitHub"), for a screen whose title already says what it is for */
  readonly nameOnly?: boolean;
}) {
  const t = useT();
  const [lastProvider, setLastProvider] = useState<AccountProvider | null>(null);
  const groupBusy = busy && (busyProvider === null || !providers.includes(busyProvider));
  const preferredRetry = busyProvider ?? failedProvider ?? lastProvider;
  const retryProvider = preferredRetry && providers.includes(preferredRetry) ? preferredRetry : providers[0] ?? "github";
  return (
    <div className="account-sign-in" {...(groupBusy ? { "aria-busy": "true" } : {})}>
      <div className="account-providers flex flex-col gap-2">
        {PROVIDERS.filter((provider) => providers.includes(provider)).map((provider) => {
          const isBusy = busy && busyProvider === provider;
          return (
            <button
              key={provider}
              type="button"
              className="btn account-provider relative inline-flex h-auto min-h-[var(--touch-target)] w-full min-w-0 items-center justify-center border border-border bg-elevated px-[calc(var(--space-4)+var(--icon-size)+var(--space-2))] py-2 text-center leading-[var(--lh-tight)] font-medium whitespace-normal wrap-anywhere text-text-strong hover:enabled:border-border-strong hover:enabled:bg-hover hover:enabled:text-text-strong [@media(max-width:240px)]:ps-[calc(var(--space-3)+var(--icon-size)+var(--space-2))] [@media(max-width:240px)]:pe-3 [&>.account-provider-mark]:absolute [&>.account-provider-mark]:start-4 [&>.account-provider-mark]:size-[var(--icon-size)] [@media(max-width:240px)]:[&>.account-provider-mark]:start-3"
              data-provider={provider}
              aria-busy={isBusy ? "true" : undefined}
              disabled={busy}
              onClick={() => {
                if (!busy) {
                  setLastProvider(provider);
                  onSignIn(provider);
                }
              }}
            >
              {isBusy
                ? <span className="boot-spinner account-provider-mark account-provider-spinner size-[var(--icon-size)] flex-none border-2" aria-hidden="true" />
                : <ProviderMark provider={provider} />}
              {nameOnly ? PROVIDER_NAMES[provider] : providerLabel(provider, t)}
            </button>
          );
        })}
      </div>
      {notice !== null && error === null && <p className="account-fineprint account-notice mt-4 mb-0 text-xs leading-[var(--lh-base)] text-balance wrap-anywhere text-text-dim [&_a]:text-inherit [&_a]:underline [&_a]:underline-offset-[0.15em]" role="status">{notice}</p>}
      {error !== null && (
        <div className="account-error-block mt-3 mb-0 flex flex-col items-start gap-2 text-start [&>.account-error]:m-0" role="alert">
          <p className="account-error">{error} {t("The PCs this device is paired with still work.")}</p>
          <button
            type="button"
            className="btn account-error-retry self-start"
            data-action="retry-signin"
            disabled={busy}
            onClick={() => { if (!busy) onSignIn(retryProvider); }}
          >
            {t("Try again")}
          </button>
        </div>
      )}
    </div>
  );
}


/** A directory heartbeat is a reach observation, not an approval or a pairing. */
function accountDescription(row: PcRow, pc: MyPc, pairing: string, t: ReturnType<typeof useT>): string {
  if (row.word === "unknown") return pairing;
  const word = pcWordText(row.word, t);
  // Seen recently and Checking… both say no check has settled yet, so the pairing fact still follows the word
  const detail = row.word === "seen" || row.word === "checking" ? pairing : row.word === "off" ? outOfReachReason(row, pc.last_seen_at, t) : null;
  return detail ? `${word} · ${detail}` : word;
}

export function accountPcStateText(pc: MyPc, t: ReturnType<typeof useT>, row = pcRow({ pc })): string {
  const pairing = !pc.paired ? t("Needs approval") : pc.linked ? t("Ready") : t("Ready · not in the account yet");
  return accountDescription(row, pc, pairing, t);
}

export function listedPcStateText(pc: MyPc, t: ReturnType<typeof useT>, row = pcRow({ pc })): string {
  if (pc.paired) return accountPcStateText(pc, t, row);
  return accountDescription(row, pc, pc.joined === true ? t("In your account") : t("Waiting to be added"), t);
}

/**
 * The sign-in whose list the page shows, for `account`, to take a PC out of that list: when another sign-in (or none)
 * took its place meanwhile (another tab), SignedOutError, so nothing is removed from that one's list.
 */
export async function signInOfAccount(service: Pick<AccountService, "session">, account: string): Promise<AccountSession> {
  const session = await service.session();
  if (session === undefined || session.account !== account) throw new SignedOutError();
  return session;
}

/** The start of a PC's relay ID after its name, where another PC drawn beside it has that name (next/bridge/lib/pcNames.ts). */
export function NameTail({ tail }: { readonly tail: string | undefined }) {
  return tail === undefined ? null : <span className="relay-shell-pc-tail font-normal text-text-dim"> · {tail}</span>;
}

/** The account's PCs in a PC's own Settings list, one row each; an offline one is removed in Manage account. `tails`: by relay ID. */
export function AccountPcRows({ rows, onChanged, tails }: { readonly rows: readonly PageAccountRow[]; readonly onChanged: () => void; readonly tails?: ReadonlyMap<string, string> }) {
  const t = useT();
  const refresh = useEffectEvent(onChanged);
  useEffect(() => {
    const changed = () => refresh();
    window.addEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed);
    return () => window.removeEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed);
  }, []);
  return rows.map(({ pc, row }) => {
    const word = pcWordText(row.word, t);
    const description = "paired" in pc ? listedPcStateText(pc, t, row) : word;
    return <li key={pc.server_id} className={`devices-row${row.word === "off" || row.word === "update" || row.word === "failed" ? " is-away" : ""}`} data-pc-state={row.word} data-account-pc={pc.server_id}>
      <div className="devices-name">
        <span className="settings-label">{pc.name}<NameTail tail={tails?.get(pc.server_id)} /><span className={badgeClasses("devices-kind ml-[var(--space-2)] align-middle", { tone: "neutral" })}>PC</span></span>
        <span className="settings-description">{row.word === "unknown" && "paired" in pc ? `${word} · ${description}` : description}</span>
      </div>
      <CheckOpenAgain retry={row.retryOpen} /><AddBack run={row.addBack} />
    </li>;
  });
}

export function NoAccountPcHint({ provider }: { readonly provider: AccountProvider }) {
  const t = useT();
  return <p className="settings-hint account-no-pc pt-2" role="note">{t("No PC in this account yet. Signed in with {provider}: each way of signing in is a separate Ovis account until you link them.", { provider: PROVIDER_NAMES[provider] })}</p>;
}

export function PcStatusLine({ row, lastSeenAt = null }: { readonly row: PcRow; readonly lastSeenAt?: string | null }) {
  const t = useT();
  const text = pcWordText(row.word, t);
  if (row.word === "on" && row.answer) return <ConnectionLine state={row.answer} word={text} />;
  if (row.word === "checking") return <ConnectionLine state={{ kind: "checking" }} word={text} />;
  return <ConnectionLine state={{ kind: "offline", text }} dot={row.dot ?? null} reason={outOfReachReason(row, lastSeenAt, t)} />;
}

export function CheckPcsButton({ status, onCheck }: { readonly status: ReadonlyMap<string, PcStatus>; readonly onCheck: () => void }) {
  const t = useT();
  const checking = [...status.values()].some((probe) => pcRow({ probe }).checking);
  return (
    <div className="relay-shell-check flex justify-end">
      <button
        type="button"
        className="btn btn-ghost relay-shell-check-btn min-w-[calc(var(--space-8)*3)] tabular-nums"
        aria-busy={checking ? "true" : undefined}
        onClick={onCheck}
        disabled={checking}
      >
        {checking ? t("Checking…") : t("Check now")}
      </button>
    </div>
  );
}

export function AccountPcList({ pcs, onJoin, status }: { readonly pcs: readonly MyPc[]; readonly onJoin?: (pc: MyPc) => void; readonly status?: ReadonlyMap<string, PcStatus> }) {
  const t = useT();
  const pageRow = usePagePcRow();
  // two PCs of one name are told apart by the start of their relay IDs (next/bridge/lib/pcNames.ts)
  const tails = nameTails(pcs.map((pc) => ({ key: pc.server_id, name: pc.name, serverId: pc.server_id })));
  return (
    <UiFrame className="mt-2 mb-4">
      <UiFramePanel className="overflow-hidden">
        <ul className="relay-shell-pcs m-0 list-none divide-y divide-border-hairline p-0">
          {pcs.map((pc) => {
            const probe = status?.get(pc.server_id);
            const row = pageRow(pc.server_id, { pc, probe });
            // Without a check this is the pairing mark, not evidence of a successful probe.
            const dot = row.dot ?? (probe === undefined ? (pc.paired ? "ready" : "needs-you") : undefined);
            const body = (
              <span className="account-pc-text flex min-w-0 flex-1 flex-col">
                <span className="relay-shell-pc-name min-w-0 flex-1 wrap-anywhere">{pc.name}<NameTail tail={tails.get(pc.server_id)} /></span>
                {probe && row.word !== "update"
                  ? <PcStatusLine row={row} lastSeenAt={pc.last_seen_at} />
                  : <span className="account-pc-state inline-flex items-center gap-1 text-sm font-normal wrap-anywhere text-text-dim">{dot && <StatusDot state={dot} size="inline" />}{accountPcStateText(pc, t, row)}</span>}
              </span>
            );
            return (
              <li key={pc.server_id} className="px-[var(--space-3)]" data-pc-state={row.word}>
                {pc.paired
                  ? <a className="relay-shell-pc flex min-h-[var(--touch-target)] items-center gap-3 py-2 text-md font-medium text-text-strong no-underline hover-fine:hover:text-accent" href={serverScopePath(pc.server_id)}>{body}<ChevronRight className="relay-shell-pc-glyph size-[var(--icon-size)] flex-none text-text-dim" aria-hidden="true" /></a>
                  : pc.join && onJoin
                    ? <button type="button" className="relay-shell-pc account-pc-join flex min-h-[var(--touch-target)] w-full cursor-pointer items-center gap-3 border-0 bg-transparent py-2 text-start font-[inherit] text-md font-medium text-text-strong no-underline hover-fine:hover:text-accent" onClick={() => onJoin(pc)}>{body}<ChevronRight className="relay-shell-pc-glyph size-[var(--icon-size)] flex-none text-text-dim" aria-hidden="true" /></button>
                    : <div className="relay-shell-pc account-pc-waiting flex min-h-[var(--touch-target)] items-center gap-3 py-2 text-md font-medium text-text-strong no-underline">{body}</div>}
                <CheckOpenAgain retry={row.retryOpen} /><AddBack run={row.addBack} />
              </li>
            );
          })}
        </ul>
      </UiFramePanel>
    </UiFrame>
  );
}
