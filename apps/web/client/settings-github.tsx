import { ExternalLink } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { go } from "./go.ts";
import type { PcView } from "./pc.ts";
import { ownOf } from "./pcs.ts";
import { change, saved, subscribeSettings } from "./settings.ts";
import { dw } from "./settings-devices-words.ts";
import { onlyWatches } from "./settings-sync.ts";
import { AlertBox, Badge, BTN, Card, pcApi, readError, Row, Toggle, Unreached } from "./settings-parts.tsx";
import { use } from "./used.ts";
import { fetch, HOME } from "./way.ts";
import { t } from "./words.ts";

interface GitHubAccount { host: string; login: string; active: boolean }
type GitHubStatus = { gh: "missing" } | { gh: "found"; accounts: GitHubAccount[] };
type ReadState = { kind: "loading" } | { kind: "failed"; message: string } | { kind: "read"; status: GitHubStatus };

const GH_INSTALL_URL = "https://cli.github.com";
const activeAccounts = (list: readonly GitHubAccount[]): GitHubAccount[] => { const active = list.filter((a) => a.active); return active.length > 0 ? active : [...list]; };

/** What this browser has of it; undefined where that is nothing. */
function keptPrs(): boolean | undefined {
  const kept = saved("ovis:settings"), shows = typeof kept === "object" && kept !== null ? (kept as Record<string, unknown>)["showPullRequests"] : undefined;
  return typeof shows === "boolean" ? shows : undefined;
}

/** Settings → GitHub: shared pull-request toggle (saved before flip) and per-PC gh CLI status / sign-in. */
export function GitHubSettings({ pcs, watchOnly }: { pcs: readonly PcView[]; watchOnly: boolean }) {
  const own = ownOf(pcs), ownLive = own.connection === "live", allPcs = pcs.filter((pc) => !pc.twin);
  const [showPrs, setShowPrs] = useState<boolean>(() => keptPrs() ?? true);
  const [prLoading, setPrLoading] = useState(ownLive), [prSaving, setPrSaving] = useState(false);
  const [prError, setPrError] = useState<{ message: string; pendingValue?: boolean } | null>(null);

  const loadPrSetting = useCallback(async () => {
    if (!ownLive) { setPrLoading(false); return; }
    setPrLoading(true);
    try {
      const res = await fetch(`${own.address}/api/preferences`, { cache: "no-store" });
      if (!res.ok) return setPrError({ message: (await readError(res, dw.github.loadFailed)).message });
      const doc = await res.json() as { settings?: Record<string, unknown> };
      setShowPrs(typeof doc.settings?.["showPullRequests"] === "boolean" ? doc.settings["showPullRequests"] : true);
      setPrError(null);
    } catch { setPrError({ message: dw.github.loadFailed }); } finally { setPrLoading(false); }
  }, [own.address, ownLive]);

  useEffect(() => { void loadPrSetting(); }, [loadPrSetting]);
  // another window saved it. What this one could not save waits for whoever chose it all the same
  const heard = useRef(keptPrs()), hear = useEffectEvent(() => {
    const now = keptPrs();
    if (prSaving || now === heard.current) return;
    heard.current = now;
    if (now !== undefined) setShowPrs(now);
  });
  useEffect(() => { hear(); return subscribeSettings(() => { hear(); }); }, [prSaving]);

  const savePrSetting = async (next: boolean): Promise<void> => {
    if (watchOnly || !ownLive || prSaving) return;
    setPrSaving(true);
    try {
      const res = await fetch(`${own.address}/api/preferences`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ settings: { showPullRequests: next } }) });
      if (!res.ok) {
        const err = await readError(res, dw.github.saveFailed);
        // the settings say so above every page
        if (err.code === "read_only") { setPrError(null); return onlyWatches(); }
        return setPrError({ message: `${dw.github.saveFailed} (${err.message})`, pendingValue: next });
      }
      setPrError(null); setShowPrs(next); change({ showPullRequests: next });
    } catch { setPrError({ message: dw.github.saveFailed, pendingValue: next }); } finally { setPrSaving(false); }
  };

  return <>
    <Unreached pc={own} gone={dw.devices.awayPc} itself={t.host} />
    <Card>
      <Row label={dw.github.showPrs} help={dw.github.showPrsDesc}>
        <Toggle label={dw.github.showPrs} checked={showPrs} disabled={watchOnly || !ownLive || prLoading || prSaving} onChange={(v) => void savePrSetting(v)} />
      </Row>
      {prError && <AlertBox message={prError.message} retryLabel={dw.github.retry} disabled={prLoading || prSaving} onRetry={() => void (prError.pendingValue !== undefined ? savePrSetting(prError.pendingValue) : loadPrSetting())} />}
    </Card>
    {!watchOnly && allPcs.length > 0 && <Card group="github-accounts" title={dw.github.cliTitle}>{allPcs.map((pc) => <GitHubPcRow key={pc.address} pc={pc} many={allPcs.length > 1} />)}</Card>}
  </>;
}

function GitHubPcRow({ pc, many }: { pc: PcView; many: boolean }) {
  const live = pc.connection === "live", [read, setRead] = useState<ReadState>({ kind: "loading" });
  const [starting, setStarting] = useState(false), [startError, setStartError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const loadStatus = useCallback(async () => {
    if (!live) return;
    setRead({ kind: "loading" });
    try {
      const res = await fetch(pcApi(pc, "workspace/github/status"), { cache: "no-store" });
      if (!mounted.current) return;
      if (!res.ok) { const err = await readError(res, dw.github.readFailed); return setRead({ kind: "failed", message: err.code === "read_only" ? t.onlyWatches : dw.github.readFailed }); }
      setRead({ kind: "read", status: await res.json() as GitHubStatus });
    } catch { if (mounted.current) setRead({ kind: "failed", message: dw.github.readFailed }); }
  }, [live, pc.id, pc.address]);

  useEffect(() => { void loadStatus(); }, [loadStatus]);

  const signIn = async (): Promise<void> => {
    if (!live || starting) return;
    setStarting(true); setStartError(null);
    try {
      const res = await fetch(pcApi(pc, "workspace/github/sign-in"), { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: "{}" });
      if (!mounted.current) return;
      if (!res.ok) { const err = await readError(res, dw.github.signInFailed); return setStartError(err.code === "gh_missing" ? dw.github.missing : dw.github.signInFailed); }
      const { pane_id } = await res.json() as { pane_id?: string };
      if (pane_id) go(`${HOME}${pc.address}/pane/${encodeURIComponent(pane_id)}/terminal`);
      else setStartError(dw.github.signInFailed);
    } catch { if (mounted.current) setStartError(dw.github.signInFailed); } finally { if (mounted.current) setStarting(false); }
  };

  const label = <>{pc.name || t.host}{many && pc.id === null && <> <Badge tone="accent">{dw.devices.thisPc}</Badge></>}</>;
  if (!live) return <Row label={label} state={pc.cut ? dw.devices.disconnected : (t.connection[pc.connection] || dw.github.awayPc)} />;
  const status = read.kind === "read" ? read.status : null, accounts = status?.gh === "found" ? activeAccounts(status.accounts) : [];
  const line = startError ?? (read.kind === "loading" ? dw.github.checking : read.kind === "failed" ? read.message : status?.gh === "missing" ? dw.github.missing : accounts.length === 0 ? dw.github.notSignedIn : accounts.map((a) => a.host === "github.com" ? `@${a.login}` : `@${a.login} (${a.host})`).join(", "));
  return (
    <Row label={label} help={dw.github.cliDesc} state={<span role={startError || read.kind === "failed" ? "alert" : "status"} className={startError || read.kind === "failed" ? "text-blocked" : "text-text"}>{line}</span>}>
      {read.kind === "failed" ? <button type="button" {...use("trouble_again")} className={BTN} onClick={() => void loadStatus()}>{dw.github.retry}</button>
        : status?.gh === "missing" ? <a {...use("settings_github")} className={BTN} href={GH_INSTALL_URL} target="_blank" rel="noreferrer">{dw.github.installGh}<ExternalLink size={13} aria-hidden="true" /></a>
        : status?.gh === "found" && <button type="button" {...use("settings_github")} className={BTN} disabled={starting} aria-busy={starting} onClick={() => void signIn()}>{accounts.length === 0 ? dw.github.signIn : dw.github.signInAgain}</button>}
    </Row>
  );
}
