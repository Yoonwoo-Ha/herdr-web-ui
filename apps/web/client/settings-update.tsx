import { useContext, useEffect, useRef, useState } from "react";
import { UPDATE_HEADER } from "../../../packages/wire/preferences.ts";
import type { Counts, Updates } from "../../../packages/wire/updates.ts";
import { within } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { inWords } from "./refused.ts";
import { BTN, BTN_PRIMARY, readError, Row, Toggle, Words } from "./settings-parts.tsx";
import { Sure } from "./sure.tsx";
import { useTold } from "./told.ts";
import { use } from "./used.ts";
import { fetch } from "./way.ts";
import { t } from "./words.ts";

const LOOK_MS = 15_000, LOOK_CLOSELY_MS = 2_000, DOCS = "https://github.com/ovis-sh/ovis/blob/main/";
interface Failed { code: string | null; message: string }
/** No answer came: whether it was done, the PC alone knows. */
const LOST: Failed = { code: null, message: t.maybeDone };
/** Asks the PC for it; answers with what it says, or why it did not do it, by its code and in the words of who reads. Without a code, something on the way to the PC answered, and a 504 did not wait for it. */
const send = <T,>(url: string, body: unknown): Promise<{ said: T; why?: never } | { why: Failed }> => fetch(url, { method: "POST", headers: { "content-type": "application/json", [UPDATE_HEADER]: "1" }, body: JSON.stringify(body), signal: within(LOOK_MS) })
  .then(async (r) => { if (r.ok) return { said: await r.json() as T }; const why = await readError(r, t.notDone); return { why: why.code === null || r.status === 504 ? LOST : why }; }).catch(() => ({ why: LOST }));
const Out = ({ to, children }: { to: string; children: string }) => <a {...use("settings_links")} className="font-medium text-accent hover:underline touch:inline-block touch:py-3" href={`${DOCS}${to}`} target="_blank" rel="noreferrer">{children}</a>;

/** The Ovis of this PC, and a newer one. It starts anew under whoever works there, so it is asked for first. */
export function VersionRow({ own: { address }, watchOnly }: { own: PcView; watchOnly: boolean }) {
  const w = useContext(Words)!.about, [now, setNow] = useState<Updates | null>(null), [runs, setRuns] = useState<string | null>(null), [asking, setAsking] = useState(false), [failed, setFailed] = useState<Failed | null>(null);
  /** The release that somebody was shown as they pressed: no other one is installed. */
  const [chosen, choose] = useState<{ revision: string; version: string } | null>(null), look = useRef(() => {}), closely = useRef(0);
  useEffect(() => {
    const over = new AbortController();
    let next: ReturnType<typeof setTimeout> | undefined, turn = 0, last: Updates | null = null;
    const read = async (): Promise<void> => {
      clearTimeout(next);
      const mine = ++turn, told = await fetch(`${address}/api/updates`, { cache: "no-store", signal: within(LOOK_MS, over.signal) })
        .then(async (r) => { const all = r.ok ? await r.json() as Updates : null; return all?.error ? { ...all, error: await inWords(all.error) } : all; }).catch(() => null);
      if (over.signal.aborted || mine !== turn) return;
      // it was taken all the same, or it is another matter by now: what was said of the last press holds no longer
      if (told && last && (told.checked_at !== last.checked_at || told.current_version !== last.current_version || ["checking", "building", "restarting"].includes(told.phase))) setFailed(null);
      if (told) setNow(last = told);
      // nobody answers while the PC starts anew
      next = setTimeout(() => void read(), Date.now() < closely.current || (last && last.phase !== "idle" && last.phase !== "error") ? LOOK_CLOSELY_MS : LOOK_MS);
    };
    look.current = () => void read();
    void read();
    // an Ovis that does not update itself names no version there
    void fetch(`${address}/api/health`).then((r) => r.ok ? r.json() as Promise<{ version?: string }> : null).then((told) => { if (!over.signal.aborted) setRuns(told?.version ?? null); }, () => {});
    return () => { over.abort(); clearTimeout(next); };
  }, [address]);
  const version = now?.current_version ?? runs;
  if (!version) return null;
  const ask = async (path: "check" | "install", body: object): Promise<void> => {
    setAsking(true); setFailed(null);
    const { why = null } = await send(`${address}/api/updates/${path}`, body);
    setAsking(false); setFailed(why); choose(null);
    if (!why) setNow((was) => was && { ...was, phase: "checking", error: null, error_code: null });
    closely.current = Date.now() + LOOK_MS; look.current();
  };
  const { phase = "idle", available, latest_version: newer, latest_revision: revision, blocked_reason: blocked } = now ?? {}, busy = asking || phase === "checking" || phase === "building" || phase === "restarting", offered = available && newer && revision ? { version: newer, revision } : null, isOld = offered && !blocked && !now?.revision_bound_install, fits = !blocked && !isOld ? offered : null;
  const why = failed && !(failed === LOST && phase === "error") ? failed.message : now?.error, wrong = failed?.code === "update_offer_changed" || now?.error_code === "update_offer_changed" ? w.changed : why && w.blocked(why);
  const stands = phase === "building" ? w.building : phase === "restarting" ? w.restarting : busy ? w.checking : offered ? w.newer(`v${offered.version}`) : now?.checked_at && !blocked && !wrong ? w.latest : null;
  return <><Row label={w.version} help={w.versionHelp} wide state={!busy && wrong ? <span role="alert" className="text-blocked">{wrong}</span> : blocked ? w.blocked(blocked) : isOld ? w.restartFirst : null}>
    <span className="text-sm text-dim">{w.running(`v${version}`)}</span>
    {stands && <span role="status" className="text-xs text-dim">{stands}</span>}
    {offered && !busy && <span className="text-xs"><Out to="CHANGELOG.md">{w.changelog}</Out></span>}
    {/* it keeps the keyboard while the PC is at it */}
    {now?.managed && !watchOnly && <button type="button" {...use("settings_update")} className={`${fits ? BTN_PRIMARY : BTN} aria-disabled:opacity-50`} aria-disabled={busy || undefined} onClick={() => { if (!busy) void (fits ? choose(fits) : ask("check", {})); }}>{fits ? w.update : w.check}</button>}
  </Row>
    {chosen && <Sure title={w.update} text={`${w.newer(`v${chosen.version}`)} ${w.ready}`} yes={w.update} busy={asking} act={() => void ask("install", { expected_revision: chosen.revision })} onClose={() => choose(null)} />}
  </>;
}

/** Whether anonymous counts go out from this PC, and all that is in them. */
export function CountsRow({ own: { address }, watchOnly }: { own: PcView; watchOnly: boolean }) {
  const w = useContext(Words)!, url = `${address}/api/telemetry`, { told: now, read, change } = useTold<Counts>(url), [saving, setSaving] = useState(false), [failed, setFailed] = useState<string | null>(null);
  if (!now) return null;
  const turn = async (enabled: boolean): Promise<void> => {
    setSaving(true);
    const tell = change(), answer = await send<Counts>(url, { enabled });
    if (answer.why) await read(); else tell(answer.said);
    setFailed(answer.why?.message ?? null); setSaving(false);
  };
  const { enabled, blocked_by_env: blocked, next, active, counts, settings_use: changed } = now;
  return <Row label={w.old.telemetry} help={w.old.telemetryHelp} state={<>
    {failed && <p role="alert" className="text-blocked">{failed}</p>}
    {blocked && <p>{w.about.countsBlocked}</p>}
    <details><summary {...use("settings_what_is_sent")} className="w-fit cursor-pointer text-dim touch:py-3">{w.about.sent}</summary><pre tabIndex={0} className="max-h-56 overflow-auto rounded-sm border border-hair bg-well px-3 py-2 font-mono">{[next, active, counts, changed].filter(Boolean).map((one) => JSON.stringify(one, null, 2)).join("\n\n")}</pre><Out to="docs/guide.md#anonymous-usage-counts">{w.about.fields}</Out></details>
  </>}>{blocked || watchOnly ? <span className="text-sm text-dim">{enabled && !blocked ? w.old.on : w.off}</span> : <Toggle label={w.old.telemetry} checked={enabled} disabled={saving} onChange={(on) => void turn(on)} />}</Row>;
}
