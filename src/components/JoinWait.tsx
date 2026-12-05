import "./JoinWait.css";

import { useT } from "../lib/i18n.ts";

export function JoinWait({ pc }: { readonly pc: string }) {
  const t = useT();
  return <div className="join-wait" role="status">{t("Waiting for {pc}…", { pc })}</div>;
}
