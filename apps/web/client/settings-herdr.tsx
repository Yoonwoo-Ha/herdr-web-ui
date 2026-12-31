import { useContext, useEffect, useRef, useState } from "react";
import { UPDATE_HEADER } from "../../../packages/wire/preferences.ts";
import { within } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { BTN, BTN_PRIMARY, readError, Row, Words } from "./settings-parts.tsx";
import { use } from "./used.ts";
import { fetch } from "./way.ts";
import { t } from "./words.ts";

/** What the host says at /api/herdr/update (packages/protocol/update.ts, HerdrUpdateStatus). */
interface HerdrUpdate { supported: boolean; phase: "idle" | "updating" | "error"; server_version: string | null; binary_version: string | null; stale: boolean; output: string | null; finished_at: string | null }
const LOOK_MS = 15_000, LOOK_CLOSELY_MS = 1_500;

/** herdr itself, updated by the host: `herdr update` typed into a pane is refused there. Nothing where the host cannot. */
export function HerdrRow({ own, watchOnly }: { own: PcView; watchOnly: boolean }) {
  const w = useContext(Words)!, address = `${own.address}/api/herdr/update`, [status, setStatus] = useState<HerdrUpdate | null>(null), [asking, setAsking] = useState(false), /** `since`: no answer came, and the last update the PC knew of ended then. */ [failed, setFailed] = useState<{ why: string; since?: string | null } | null>(null), look = useRef(() => {});
  useEffect(() => {
    const over = new AbortController();
    let next: ReturnType<typeof setTimeout> | undefined, turn = 0;
    const read = async (): Promise<void> => {
      clearTimeout(next);
      const mine = ++turn, told = await fetch(address, { cache: "no-store", signal: within(LOOK_MS, over.signal) }).then((r) => r.ok ? r.json() as Promise<HerdrUpdate> : null, () => null).catch(() => null);
      if (over.signal.aborted || mine !== turn) return;
      if (told) setStatus(told);
      next = setTimeout(() => void read(), told?.phase === "updating" ? LOOK_CLOSELY_MS : LOOK_MS);
    };
    look.current = () => void read();
    void read();
    return () => { over.abort(); clearTimeout(next); };
  }, [address]);
  if (!status?.supported) return null;
  const update = async (): Promise<void> => {
    setAsking(true); setFailed(null);
    try {
      const r = await fetch(address, { method: "POST", headers: { [UPDATE_HEADER]: "1" }, signal: within(LOOK_MS) });
      if (r.ok) { setStatus({ ...status, phase: "updating", output: null }); look.current(); } else setFailed({ why: (await readError(r, t.notDone)).message });
    } catch { setFailed({ why: t.maybeDone, since: status.finished_at }); look.current(); }
    setAsking(false);
  };
  const busy = asking || status.phase === "updating", stale = status.stale && status.binary_version && status.server_version, wrong = status.phase === "error";
  // that nobody knows whether it was done holds only until the PC says that it is at it, or how it ended
  const known = failed?.since !== undefined && (status.phase === "updating" || status.finished_at !== failed.since);
  const says = failed && !known ? <span role="alert" className="text-blocked">{failed.why}</span> : busy ? <span role="status">{w.about.updatingHerdr}</span>
    : status.output ? <pre role={wrong ? "alert" : undefined} className={`max-h-48 overflow-auto font-mono whitespace-pre-wrap wrap-anywhere ${wrong ? "text-blocked" : "text-dim"}`}>{status.output}</pre>
    : wrong ? <span role="alert" className="text-blocked">{w.about.herdrFailed}</span> : stale ? w.about.herdrStale(status.binary_version!, status.server_version!) : null;
  return <Row label="herdr" help={w.about.herdrHelp} keywords={w.about.updateHerdr} state={says}><button type="button" {...use("settings_update_herdr")} className={stale ? BTN_PRIMARY : BTN} disabled={busy || watchOnly} onClick={() => void update()}>{w.about.updateHerdr}</button></Row>;
}
