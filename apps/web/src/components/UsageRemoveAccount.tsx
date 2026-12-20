import { useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import type { ProviderUsage } from "../../../../packages/protocol/protocol.ts";
import { ApiError } from "@ovis/sdk/host";
import { removeUsageAccount, restoreUsageAccount } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { PROVIDER_NAME, RECORDER_NAME, usageName } from "../lib/usage.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

/** Forget a list entry, not a CLI credential: Restore under Removed from Ovis, or its next followed sign-in, brings it back. */
export function UsageRemoveAccount({ usage }: { readonly usage: ProviderUsage }) {
  const t = useT();
  const [confirm, setConfirm] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const name = usageName(usage);
  return <>
    <button ref={trigger} type="button" className="icon-button" aria-label={t("Remove {name}", { name })} title={t("Remove {name}", { name })} onClick={() => setConfirm(true)}>
      <Trash2 aria-hidden="true" />
    </button>
    {confirm && <ConfirmDialog title={t("Remove {name}?", { name })}
      body={usage.recorded?.signed_in === false
        ? t("Remove this account from Ovis? {tool} keeps its record of it, and Restore under Removed from Ovis brings it back.", { tool: RECORDER_NAME[usage.recorded.by] })
        : t("Remove this account from Ovis? Its CLI sign-in and credentials stay on this PC, and Restore under Removed from Ovis brings it back.")}
      confirmLabel={t("Remove")} onClose={() => setConfirm(false)} onConfirm={async () => {
        const parent = trigger.current?.closest<HTMLElement>("[data-section]");
        await removeUsageAccount(usage.key);
        setConfirm(false);
        window.dispatchEvent(new Event("herdr-usage-changed"));
        parent?.focus();
      }} />}
  </>;
}

export function UsageRemovedAccounts({ removed }: { readonly removed: readonly ProviderUsage[] }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  if (removed.length === 0) return null;
  const restore = async (usage: ProviderUsage): Promise<void> => {
    setBusy(true);
    setError(null);
    const parent = list.current?.closest<HTMLElement>("[data-section]");
    try {
      await restoreUsageAccount(usage.key);
      window.dispatchEvent(new Event("herdr-usage-changed"));
      parent?.focus();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.detail : cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  return <div ref={list} className="usage-removed flex flex-col gap-1.5 pb-1">
    <p className="usage-removed-title m-0 px-[var(--space-4)] pt-2 [.agents-details_&]:px-0 [.agents-details_&]:pt-0 text-text-dim text-meta font-medium">{t("Removed from Ovis")}</p>
    <ul className="agents-accounts" aria-label={t("Removed from Ovis")}>
      {removed.map((usage) => {
        const name = usageName(usage);
        return <li key={usage.key} className="usage-accounts-row">
          <span className="usage-accounts-account text-text-dim text-sm" title={usage.account ?? undefined}>{usage.account ?? PROVIDER_NAME[usage.id]}</span>
          <button type="button" className="btn btn-ghost" aria-label={t("Restore {name}", { name })} disabled={busy} onClick={() => void restore(usage)}>{t("Restore")}</button>
        </li>;
      })}
    </ul>
    {error && <p className="settings-hint account-error m-0 px-[var(--space-4)] [.agents-details_&]:px-0 text-status-blocked" role="alert">{error}</p>}
  </div>;
}
