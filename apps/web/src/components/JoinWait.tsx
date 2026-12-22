import { useT } from "../lib/i18n.ts";
import { useNow } from "../lib/liveClock.ts";

/**
 * The wait for a PC. `retryAt`: the PC has not read this device's sign-in from the account yet, and the page asks again
 * then (ms since the epoch): the seconds left are counted down. `why`: what keeps the PC from taking this device now.
 */
export function JoinWait({ pc, retryAt, why }: { readonly pc: string; readonly retryAt?: number | undefined; readonly why?: string | undefined }) {
  const t = useT();
  const now = useNow(1_000, retryAt !== undefined, retryAt);
  if (retryAt === undefined) return <div className="join-wait w-full wrap-anywhere" role="status">{t("Waiting for {pc}…", { pc })}{why && <p className="mt-2 mb-0 text-text-dim">{why}</p>}</div>;
  const seconds = Math.max(0, Math.ceil((retryAt - now) / 1_000));
  return <div className="join-wait w-full wrap-anywhere" role="status">{t("{pc} may not have seen your sign-in yet. Trying again in {seconds} s.", { pc, seconds })}</div>;
}
