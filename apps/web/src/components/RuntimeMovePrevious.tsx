/**
 * What the herdr-core row says and offers while earlier moves' terminals still run on herdr-core (the runtime went back
 * to herdr), or while herdr-core cannot be asked: no move starts beside them, so the row's move button waits. Shells
 * this PC's own moves left, with a plain shell in front, end after a confirm that names each; anything else is only
 * listed, for the person to end on herdr-core.
 */
import { useState, type ReactNode } from "react";

import type { MoveEndPreviousOffer, MovePrevious } from "../../../../packages/protocol/runtime-move.ts";
import { confirmEndPrevious, prepareEndPrevious } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { said } from "../lib/runtimeMove.ts";

export function useEarlierMove(previous: MovePrevious | null, onEnded: () => void): { action: ReactNode; condition: ReactNode } {
  const t = useT();
  const [offer, setOffer] = useState<MoveEndPreviousOffer | null>(null);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (previous === null) return { action: null, condition: null };
  // the move's own button, held: the sentence below says why
  const held = <button type="button" className="btn" disabled>{t("Move…")}</button>;
  if (!previous.checked) {
    return { action: held, condition: <p className="runtime-move-previous-lead m-0 mt-1 text-text text-sm">{t("Ovis could not check herdr-core for terminals an earlier move left there, so it does not move now. Look again in a moment.")}</p> };
  }
  const { shells, running, others } = previous;
  const left = shells + running.length + others;
  const act = async (deed: () => Promise<void>): Promise<void> => {
    setPending(true);
    setError(null);
    setNote(null);
    try { await deed(); }
    catch (reason: unknown) { setOffer(null); setError(said(reason)); onEnded(); }
    finally { setPending(false); }
  };
  const ask = () => act(async () => { setOffer(await prepareEndPrevious()); });
  const end = (shown: MoveEndPreviousOffer) => act(async () => {
    const result = await confirmEndPrevious(shown.token);
    setOffer(null);
    if (result.skipped > 0) setNote(result.skipped === 1 ? t("One changed since you looked and was left running.") : t("{n} changed since you looked and were left running.", { n: result.skipped }));
    onEnded();
  });
  const action = offer
    ? <span className="runtime-move-previous-actions inline-flex gap-2">
      <button type="button" className="btn" disabled={pending} onClick={() => setOffer(null)}>{t("Cancel")}</button>
      <button type="button" className="btn btn-danger" disabled={pending} onClick={() => void end(offer)}>{t("End")}</button>
    </span>
    : shells > 0 ? <button type="button" className="btn" disabled={pending} onClick={() => void ask()}>{shells === 1 ? t("End the shell…") : t("End {n} shells…", { n: shells })}</button>
    : held;
  const noteClass = "runtime-move-note m-0 mt-3 first:mt-0 first:mb-3 text-text-dim text-xs";
  const condition = <>
    <p className="runtime-move-previous-lead m-0 mt-1 text-text text-sm">{left === 1 ? t("An earlier move left one terminal running on herdr-core. Move again once it is ended, so nothing is copied twice.") : t("An earlier move left {n} terminals running on herdr-core. Move again once they are ended, so nothing is copied twice.", { n: left })}</p>
    {running.length > 0 && <>
      <p className={noteClass}>{t("A program runs in these, so Ovis leaves them alone. End them on herdr-core first, for example after switching the view to herdr-core:")}</p>
      <ul className="runtime-move-previous-list m-0 mt-1 p-0 list-none text-text font-mono text-xs [overflow-wrap:anywhere]">{running.map((entry, index) => <li key={index}>{entry.command} · {entry.cwd}</li>)}</ul>
    </>}
    {others > 0 && <p className={noteClass}>{others === 1 ? t("One of them was left by a move from another Ovis on this PC: end it on herdr-core yourself.") : t("{n} of them were left by moves from another Ovis on this PC: end those on herdr-core yourself.", { n: others })}</p>}
    {offer && <div className="runtime-move-confirm m-0 mt-2 py-2 px-3 rounded-sm bg-danger-tint text-danger-text text-sm" role="alert">
      {t("Ends these shells on herdr-core. When Ovis last looked, only the shell was in front in each; a line typed there and not run is lost:")}
      <ul className="runtime-move-confirm-list m-0 mt-1 p-0 list-none font-mono text-xs [overflow-wrap:anywhere]">{offer.shells.map((shell, index) => <li key={index}>{shell.cwd}</li>)}</ul>
    </div>}
    {note && <p className={noteClass} role="status">{note}</p>}
    {error && <p className="runtime-move-error m-0 mt-3 text-status-blocked text-xs [overflow-wrap:anywhere]" role="alert">{error}</p>}
  </>;
  return { action, condition };
}
