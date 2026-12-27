import { useT } from "../lib/i18n.ts";
import type { EnrollmentState } from "../../../../next/bridge/lib/relay/device.ts";
import type { EnrollmentCompletion } from "../../../../next/bridge/lib/relay/shellState.ts";

const DETAIL_CLASS = "relay-shell-detail mt-3 mb-0 text-xs wrap-anywhere text-text-dim";

export function EnrollmentStatus({ state, retry }: { readonly state: EnrollmentState | "local" | EnrollmentCompletion | undefined; readonly retry?: () => void }) {
  const t = useT();
  if (typeof state === "object") return <p className={DETAIL_CLASS} role="status">{t("In your account")}{state.admitted !== undefined && <> · {t("Devices added: {count}", { count: state.admitted })}</>}</p>;
  switch (state) {
    case "pending": return <div className="relay-shell-wait mt-4 mb-0 grid place-items-center" role="status"><span className="boot-spinner" aria-hidden="true" /><p className={DETAIL_CLASS}>{t("Adding it to your account. Keep this open until it is done.")}</p></div>;
    case "complete": return <p className={DETAIL_CLASS} role="status">{t("In your account")}</p>;
    case "failed": return <div role="status"><p className={DETAIL_CLASS}>{t("Account setup is incomplete.")}</p>{retry && <button type="button" className="btn" data-action="retry-enrollment" onClick={retry}>{t("Try again")}</button>}</div>;
    case "local": case undefined: return null;
  }
}
