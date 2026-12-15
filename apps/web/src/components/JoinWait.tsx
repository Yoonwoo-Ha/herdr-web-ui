import { useEffect, useState } from "react";
import { useT } from "../lib/i18n.ts";

/**
 * The wait for a PC. `retryAt`: the PC has not read this device's sign-in from the account yet, and the page asks again
 * then (ms since the epoch): the seconds left are counted down.
 */
export function JoinWait({ pc, retryAt }: { readonly pc: string; readonly retryAt?: number | undefined }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (retryAt === undefined) return;
    setNow(Date.now());
    const tick = setInterval(() => { setNow(Date.now()); }, 1_000);
    return () => { clearInterval(tick); };
  }, [retryAt]);
  if (retryAt === undefined) return <div className="join-wait w-full wrap-anywhere" role="status">{t("Waiting for {pc}…", { pc })}</div>;
  const seconds = Math.max(0, Math.ceil((retryAt - now) / 1_000));
  return <div className="join-wait w-full wrap-anywhere" role="status">{t("{pc} may not have seen your sign-in yet. Trying again in {seconds} s.", { pc, seconds })}</div>;
}
