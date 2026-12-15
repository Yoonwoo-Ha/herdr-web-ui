import type { FoundHerdrSession, FoundOvis, SshTarget } from "../../../../packages/protocol/machines.ts";
import { useT } from "../lib/i18n.ts";
import { machineErrorText } from "../lib/userError.ts";

export type HerdrChoice = Pick<SshTarget, "session" | "herdr_socket" | "start_new_herdr" | "own_ovis">;

const FRESH_CHOICE = new Set(["Choose this PC's Ovis server or a running herdr session.", "A herdr session is already running on this PC. Choose it, or start a new one."]);

export function asksChoice(error: string | null | undefined, sessions: readonly FoundHerdrSession[], ownOvis: readonly FoundOvis[]): boolean {
  return (!error || FRESH_CHOICE.has(error)) && (ownOvis.length > 0 || sessions.length > 0);
}

/** A choice's place among those that read the same: " (2)" from the second on, never a path. */
const nth = <T,>(rows: readonly T[], at: number, same: (a: T, b: T) => boolean) => {
  const n = rows.slice(0, at + 1).filter((row) => same(row, rows[at]!)).length;
  return n > 1 ? ` (${n})` : "";
};

/** The running herdr sessions and a new one: the answer only where no Ovis runs; beside one they wait under Advanced settings. */
export function HerdrSessionChoices({ sessions, busy, onChoose }: { sessions: FoundHerdrSession[]; busy: boolean; onChoose(choice: HerdrChoice): void }) {
  const t = useT();
  return <div className="machine-action-buttons flex flex-wrap gap-2">
    {sessions.map((found, at) => <button key={found.socket_path} type="button" className="btn" disabled={busy} onClick={() => onChoose({ session: found.session, herdr_socket: found.socket_path, start_new_herdr: undefined, own_ovis: undefined })}>{t("Use {label}", { label: found.session ?? t("Default session") })}{nth(sessions, at, (a, b) => a.session === b.session)}</button>)}
    <button type="button" className="btn" disabled={busy} onClick={() => onChoose({ herdr_socket: undefined, start_new_herdr: true, own_ovis: undefined })}>{t("Start a new herdr here")}</button>
  </div>;
}

/** `foldedAbove`: beside an Ovis, the sessions are in the dialog's own Advanced settings, so none are drawn here. */
export function FoundHerdrChoices({ sessions, ownOvis = [], error, busy, onChoose, foldedAbove = false }: { sessions: FoundHerdrSession[]; ownOvis?: FoundOvis[] | undefined; error?: string | null; busy: boolean; onChoose(choice: HerdrChoice): void; foldedAbove?: boolean }) {
  const t = useT();
  const question = asksChoice(error, sessions, ownOvis);
  const reason = !question && error ? machineErrorText(error, t) : null;
  const herdrChoices = <HerdrSessionChoices sessions={sessions} busy={busy} onChoose={onChoose} />;
  return <div className={`machine-action${question ? " is-setup border-border" : " border-status-blocked"} mt-0 mr-3 mb-2 ml-[var(--machine-indent)] flex flex-col items-start gap-2 rounded-md border bg-elevated px-3 py-2 text-xs leading-[var(--lh-tight)]`} role="status">
    {reason !== null && <p className={`machine-action-text m-0 flex flex-col gap-[2px] text-text-dim [&_strong]:font-medium ${question ? "[&_strong]:text-text" : "[&_strong]:text-status-blocked"}`}><strong>{reason}</strong></p>}
    {ownOvis.map((found, at) => <button key={found.socket_path} type="button" className={`btn machine-action-choice h-auto min-h-[var(--control-h)] max-w-full py-1 text-start whitespace-normal ${question ? "btn-primary" : ""}`} disabled={busy} onClick={() => onChoose({ own_ovis: found.socket_path, herdr_socket: undefined, start_new_herdr: undefined })}>
      {ownOvis.length > 1 && found.port ? t("Use Ovis on this PC (herdr-core) on port {port}", { port: found.port }) : t("Use Ovis on this PC (herdr-core)")}{nth(ownOvis, at, (a, b) => ownOvis.length > 1 && a.port === b.port)}
      {found.newer_than_app && ` ${t("(update this app first)")}`}
    </button>)}
    {ownOvis.length ? !foldedAbove && <details className="machine-action-more self-stretch [&_summary]:cursor-pointer [&_summary]:text-text-dim [&[open]_summary]:mb-2"><summary>{t("Advanced settings")}</summary>{herdrChoices}</details> : <>
      {reason === null && (sessions.length ? <p className={`machine-action-text m-0 flex flex-col gap-[2px] text-text-dim [&_strong]:font-medium ${question ? "[&_strong]:text-text" : "[&_strong]:text-status-blocked"}`}><strong>{t("A herdr session is already running on this PC")}</strong><span>{t("Choose the session to use, or start a new herdr here.")}</span></p>
        : <p className={`machine-action-text m-0 flex flex-col gap-[2px] text-text-dim [&_strong]:font-medium ${question ? "[&_strong]:text-text" : "[&_strong]:text-status-blocked"}`}><strong>{t("The chosen herdr session is no longer running")}</strong><span>{t("Start it on that PC and reconnect, or start a new herdr here.")}</span></p>)}
      {herdrChoices}
    </>}
  </div>;
}
