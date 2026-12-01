import { useEffect, useState } from "react";
import { Smartphone } from "lucide-react";
import { ACCOUNT_OS_NAMES, placeName } from "../../shared/account-asker.ts";
import { apiFetch } from "../lib/api-request-id.ts";
import { ACCOUNT_RING_EVENT } from "../lib/account/doorbell.ts";
import { indexedAccountService, type PcApprovalRequest } from "../lib/account/service.ts";
import { ACCOUNT_SESSION_EVENT, type AccountSession } from "../lib/account/store.ts";
import { currentLocale, useT } from "../lib/i18n.ts";
import { SettingsRow, Toggle } from "./SettingsControls.tsx";
import type { ListedPrompt } from "./RelayPairingPrompt.tsx";

const CHANGED = "ovis-listed-approval-changed";
const LOCAL = "/api/account/approval";
type LocalRequest = Pick<PcApprovalRequest, "key" | "request" | "label" | "at"> & Partial<Pick<PcApprovalRequest, "os" | "city" | "country">>;
interface LocalState { readonly required: boolean; readonly requests: readonly LocalRequest[] }

/** A PC from before the switch, or one no longer in the account, offers no setting. */
async function localState(body?: { required: boolean } | { key: string; request: string } | { key: string; decline: string }): Promise<LocalState | null> {
  const response = await apiFetch(LOCAL, { signal: AbortSignal.timeout(5000), ...(body ? { method: "POST", headers: { "x-herdr-machine": "1", "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  if (!body && [403, 404, 405].includes(response.status)) return null;
  if (!response.ok) throw new Error(`Approval request answered ${response.status}`);
  const value = await response.json();
  return value && typeof value.required === "boolean" && Array.isArray(value.requests) ? value : null;
}

function useLocalApproval(enabled: boolean, poll: boolean) {
  const [state, setState] = useState<LocalState | null>(null);
  useEffect(() => {
    if (!enabled) { setState(null); return; }
    let seq = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const mine = ++seq;
      void localState().then(next => {
        if (mine !== seq) return;
        setState(next);
        // quickly while something waits; slowly otherwise, so a switch turned on in another window shows here too
        if (poll) timer = setTimeout(read, next?.required || next?.requests.length ? 5000 : 60_000);
      }, () => {
        if (mine === seq) timer = setTimeout(read, 5000);
      });
    };
    read();
    window.addEventListener(CHANGED, read);
    document.addEventListener("visibilitychange", read);
    return () => { seq++; clearTimeout(timer); window.removeEventListener(CHANGED, read); document.removeEventListener("visibilitychange", read); };
  }, [enabled, poll]);
  const save = async (body: Parameters<typeof localState>[0]) => {
    setState(await localState(body)); window.dispatchEvent(new Event(CHANGED));
  };
  return { state: enabled ? state : null, save };
}

export function ApprovalSetting() {
  const t = useT();
  const { state, save } = useLocalApproval(true, false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const change = async (required: boolean) => {
    setBusy(true); setError(false);
    try { await save({ required }); }
    catch { setError(true); } finally { setBusy(false); }
  };
  if (!state) return null;
  const failure = error && <span role="alert">{t("Could not reach this PC. Try again.")}</span>;
  return <SettingsRow label={t("Require approval for new devices")}>
    {failure}<Toggle label={t("Require approval for new devices")} checked={state.required} disabled={busy} onChange={required => void change(required)} />
  </SettingsRow>;
}

export function useListedApprovalPrompt(enabled: boolean): readonly ListedPrompt[] {
  const t = useT();
  const { state, save } = useLocalApproval(enabled, true);
  const r = state?.requests[0];
  if (!r) return [];
  const detail = [r.os && ACCOUNT_OS_NAMES[r.os], placeName(currentLocale(), { country: r.country ?? null, city: r.city ?? null }) ?? t("Network location unknown"), new Date(r.at).toLocaleString(currentLocale())].filter(Boolean).join(" · ");
  return [{ id: r.request, own_window: "listed", digits: "", expires_at: "", label: r.label,
    title: t("Allow {device} on {pc}?", { device: r.label, pc: t("This PC") }), detail,
    decide: decision => save(decision === "allow" ? { key: r.key, request: r.request } : { key: r.key, decline: r.request }) }];
}

export function AccountDeviceApproval({ own }: { own?: { serverId: string; request: string } | undefined }) {
  const [shown, setShown] = useState<{ session: AccountSession; rows: PcApprovalRequest[] } | null>(null);
  useEffect(() => {
    let seq = 0;
    const read = async () => {
      if (document.hidden) return;
      const mine = ++seq;
      try {
        const session = await indexedAccountService.session();
        const rows = session && await indexedAccountService.forSignIn(session).listedApprovals();
        if (mine === seq) setShown(session && rows ? { session, rows } : null);
      } catch { if (mine === seq) setShown(null); }
    };
    // every return to sight reads again: a request another device settled meanwhile goes
    const visible = () => { if (!document.hidden) void read(); };
    const reset = () => { seq++; setShown(null); void read(); };
    const events = [ACCOUNT_RING_EVENT, "ovis-account-approval-waiting"];
    for (const event of events) window.addEventListener(event, read);
    window.addEventListener(ACCOUNT_SESSION_EVENT, reset);
    document.addEventListener("visibilitychange", visible);
    // a request that comes while this page sits open without push: read again once a minute while it is in sight
    const timer = setInterval(() => { if (!document.hidden) void read(); }, 60_000);
    void read();
    return () => {
      seq++;
      clearInterval(timer);
      for (const event of events) window.removeEventListener(event, read);
      window.removeEventListener(ACCOUNT_SESSION_EVENT, reset);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);
  if (!shown) return null;
  const { session } = shown;
  const row = shown.rows.find(r => r.server_id !== own?.serverId || r.request !== own.request);
  if (!row) return null;
  const allowed = () => setShown(current => current && current.session.sign_in_id === session.sign_in_id
    ? { ...current, rows: current.rows.filter(r => r.server_id !== row.server_id || r.request !== row.request) } : current);
  // a card of its own per request: the next device waiting never inherits the button just pressed
  return <ApprovalCard key={`${row.server_id}:${row.request}`} row={row} session={session} onAllowed={allowed} />;
}

/** How long a request's Allow stays off once its card shows: the second press of a double click never approves it. */
export const ARM_MS = 600;

function ApprovalCard({ row, session, onAllowed }: { row: PcApprovalRequest; session: AccountSession; onAllowed: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [armed, setArmed] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setArmed(true), ARM_MS); return () => clearTimeout(timer); }, []);
  const locale = currentLocale();
  const allow = async () => {
    setBusy(true); setFailed(false);
    try { await indexedAccountService.forSignIn(session).allowRequest(row); onAllowed(); }
    catch { setFailed(true); } finally { setBusy(false); }
  };
  return <div className="update-notice is-paired device-notice" role="status">
    <Smartphone aria-hidden="true" /><span className="device-notice-text">
      <span>{t("Allow {device} on {pc}?", { device: row.label || t("Device"), pc: row.pc })}</span>
      <span>{t("The device connects once this PC confirms.")}</span>
      <span>{[row.os && ACCOUNT_OS_NAMES[row.os], placeName(locale, row) ?? t("Network location unknown"), new Date(row.at).toLocaleString(locale)].filter(Boolean).join(" · ")}</span>
      {failed && <span role="alert">{t("Could not approve. Try again.")}</span>}
    </span><button type="button" className="btn" disabled={busy || !armed} onClick={() => void allow()}>{t("Allow")}</button>
  </div>;
}
